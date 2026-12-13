import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { labResults, notifications } from '../src/db/schema.js';
import { processBatch, MAX_ATTEMPTS } from '../src/modules/notifications/worker.js';
import { enqueue } from '../src/modules/notifications/outbox.js';
import { as, db, P, reset, U } from './helpers.js';

beforeEach(reset);

describe('FHIR exchange', () => {
  it('maps a patient to a FHIR Patient resource', async () => {
    const res = await as(U.asha).get(`/v1/fhir/Patient/${P.john}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/fhir\+json/);
    const body = JSON.parse(res.text);
    expect(body).toMatchObject({
      resourceType: 'Patient', id: String(P.john), gender: 'male', birthDate: '1978-03-12',
      identifier: [{ value: 'MC-1001' }],
    });
    expect(body.name[0]).toMatchObject({ family: 'Mathew', given: ['John'] });
  });

  it('maps a lab result to an Observation with its reference range', async () => {
    const [r] = await db.select().from(labResults).where(eq(labResults.unit, 'mg/dL'));
    const res = await as(U.asha).get(`/v1/fhir/Observation/${r.id}`);
    const body = JSON.parse(res.text);
    expect(body).toMatchObject({
      resourceType: 'Observation', status: 'final', subject: { reference: `Patient/${P.john}` },
      valueQuantity: { value: 162, unit: 'mg/dL' },
    });
    expect(body.interpretation[0].coding[0].code).toBe('H');
  });

  it('applies the same access rules as the rest of the API', async () => {
    const [r] = await db.select().from(labResults).where(eq(labResults.unit, 'mg/dL'));
    expect((await as(U.neha).get(`/v1/fhir/Observation/${r.id}`)).status).toBe(403);
    expect((await as(U.vikram).get('/v1/fhir/Encounter/1')).status).toBe(403);
  });

  it('imports a FHIR Patient', async () => {
    const res = await as(U.neha).post('/v1/fhir/Patient').send({
      resourceType: 'Patient', name: [{ family: 'Rao', given: ['Kiran'] }], gender: 'female', birthDate: '1988-02-02',
      telecom: [{ system: 'phone', value: '+91-90000-09999' }],
    });
    expect(res.status).toBe(201);
    const body = JSON.parse(res.text);
    expect(body.identifier[0].value).toMatch(/^MC-/);
    expect(res.headers.location).toBe(`/v1/fhir/Patient/${body.id}`);
  });

  it('answers invalid resources with an OperationOutcome', async () => {
    const res = await as(U.neha).post('/v1/fhir/Patient').send({ resourceType: 'Patient', name: [] });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.text).resourceType).toBe('OperationOutcome');
  });
});

describe('notification delivery', () => {
  it('sends queued messages once', async () => {
    await enqueue(db, { channel: 'sms', recipient: '+91-1', template: 't', payload: {}, dedupeKey: 'k1' });
    await enqueue(db, { channel: 'sms', recipient: '+91-1', template: 't', payload: {}, dedupeKey: 'k1' });
    expect((await processBatch()).sent).toBe(1);
    expect((await processBatch()).sent).toBe(0);
    const [n] = await db.select().from(notifications).where(eq(notifications.dedupeKey, 'k1'));
    expect(n.status).toBe('sent');
  });

  it('retries a failing provider and then marks the message failed', async () => {
    await enqueue(db, { channel: 'email', recipient: 'a@b.test', template: 't', payload: {}, dedupeKey: 'k2' });
    const failing = { send: async () => { throw new Error('provider down'); } };
    for (let i = 0; i < MAX_ATTEMPTS; i++) await processBatch(failing);
    const [n] = await db.select().from(notifications).where(eq(notifications.dedupeKey, 'k2'));
    expect(n).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS, lastError: 'provider down' });

    const retry = await as(U.admin).post('/v1/notifications/retry-failed');
    expect(retry.body.data.requeued).toBe(1);
    expect((await processBatch()).sent).toBe(1);
  });
});

describe('health', () => {
  it('reports readiness', async () => {
    const { app } = await import('./helpers.js');
    const { default: request } = await import('supertest');
    expect((await request(app).get('/ready')).body).toMatchObject({ status: 'ready' });
  });
});
