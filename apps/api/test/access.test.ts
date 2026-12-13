import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { auditLogs, documentChunks } from '../src/db/schema.js';
import { app, as, db, P, reset, U } from './helpers.js';

beforeEach(reset);

const lastAudit = async () => (await db.select().from(auditLogs).orderBy(sql`id desc`).limit(1))[0];

describe('who is calling', () => {
  it('rejects requests without a signed-in user', async () => {
    const res = await request(app).get('/v1/patients');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('rejects an unknown user id', async () => {
    const res = await as(9999).get('/v1/patients');
    expect(res.status).toBe(401);
  });

  it('lists login accounts without a session', async () => {
    const res = await request(app).get('/v1/session/users');
    expect(res.status).toBe(200);
    expect(res.body.data.map((u: { role: string }) => u.role)).toContain('lab_tech');
  });
});

describe('record-level access', () => {
  it('lets the treating doctor read the clinical record and audits it', async () => {
    const res = await as(U.asha).get(`/v1/patients/${P.john}/record`);
    expect(res.status).toBe(200);
    expect(res.body.data.encounters.length).toBeGreaterThan(0);
    const a = await lastAudit();
    expect(a).toMatchObject({ action: 'view_clinical_record', outcome: 'allowed', patientId: P.john, actorId: U.asha });
  });

  it('denies a nurse outside the care team and audits the denial', async () => {
    const res = await as(U.ravi).get(`/v1/patients/${P.arjun}/record`);
    expect(res.status).toBe(403);
    const a = await lastAudit();
    expect(a).toMatchObject({ outcome: 'denied', patientId: P.arjun, actorId: U.ravi });
    expect(a.detail).toMatchObject({ reason: 'no_care_relationship' });
  });

  it('stops a patient reading another patient', async () => {
    const res = await as(U.john).get(`/v1/patients/${P.sara}/record`);
    expect(res.status).toBe(403);
    expect((await lastAudit()).detail).toMatchObject({ reason: 'not_own_record' });
    const own = await as(U.john).get(`/v1/patients/${P.john}/record`);
    expect(own.status).toBe(200);
  });

  it('keeps reception out of clinical data but allows demographics', async () => {
    expect((await as(U.neha).get(`/v1/patients/${P.john}/record`)).status).toBe(403);
    expect((await as(U.neha).get(`/v1/patients/${P.john}`)).status).toBe(200);
  });

  it('blocks the primary doctor when the patient revoked treatment consent', async () => {
    const res = await as(U.vikram).get(`/v1/patients/${P.lina}/record`);
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/revoked consent/);
  });

  it('applies a consent change immediately', async () => {
    expect((await as(U.asha).get(`/v1/patients/${P.john}/record`)).status).toBe(200);
    const revoke = await as(U.john).put(`/v1/patients/${P.john}/consents/treatment`).send({ status: 'revoked' });
    expect(revoke.status).toBe(200);
    expect((await as(U.asha).get(`/v1/patients/${P.john}/record`)).status).toBe(403);
  });

  it('only lets the patient, reception or admin change consent', async () => {
    const res = await as(U.asha).put(`/v1/patients/${P.john}/consents/treatment`).send({ status: 'revoked' });
    expect(res.status).toBe(403);
  });

  it('removes indexed AI text when AI consent is revoked', async () => {
    await db.insert(documentChunks).values({
      patientId: P.john, sourceType: 'encounter', sourceId: 1, chunkIndex: 0, content: 'note', contentHash: 'x',
      embedding: Array(256).fill(0.1), embedVersion: 'test',
    });
    await as(U.john).put(`/v1/patients/${P.john}/consents/ai_processing`).send({ status: 'revoked' });
    const live = await db.select().from(documentChunks).where(and(eq(documentChunks.patientId, P.john), isNull(documentChunks.deletedAt)));
    expect(live).toHaveLength(0);
  });

  it('filters the patient list to the caller\'s patients', async () => {
    const doc = await as(U.vikram).get('/v1/patients');
    const names = doc.body.data.map((p: { name: string }) => p.name);
    expect(names).toContain('Meera Iyer');
    expect(names).not.toContain('John Mathew');
    expect(names).not.toContain('Lina George'); // consent revoked
    const patient = await as(U.sara).get('/v1/patients');
    expect(patient.body.data).toHaveLength(1);
  });

  it('returns 404 for a missing patient and 400 for a bad id', async () => {
    expect((await as(U.admin).get('/v1/patients/9999')).status).toBe(404);
    expect((await as(U.admin).get('/v1/patients/abc')).body.error.code).toBe('VALIDATION_ERROR');
  });

  it('restricts the audit log to administrators', async () => {
    expect((await as(U.asha).get('/v1/audit-logs')).status).toBe(403);
    const res = await as(U.admin).get('/v1/audit-logs?outcome=denied');
    expect(res.status).toBe(200);
    expect(res.body.data.every((r: { outcome: string }) => r.outcome === 'denied')).toBe(true);
  });
});

describe('patient registration', () => {
  it('registers a patient with consents', async () => {
    const res = await as(U.neha).post('/v1/patients').send({ name: 'Test Person', dateOfBirth: '1999-01-01', phone: '+91 90000 11111' });
    expect(res.status).toBe(201);
    expect(res.body.data.mrn).toMatch(/^MC-\d+$/);
    const c = await as(U.neha).get(`/v1/patients/${res.body.data.id}/consents`);
    expect(c.body.data).toHaveLength(3);
  });

  it('rejects invalid input with field details', async () => {
    const res = await as(U.neha).post('/v1/patients').send({ name: 'X', dateOfBirth: '2999-01-01', email: 'nope' });
    expect(res.status).toBe(400);
    const paths = res.body.error.details.map((d: { path: string }) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['name', 'dateOfBirth', 'email']));
  });

  it('does not let a doctor register patients', async () => {
    expect((await as(U.asha).post('/v1/patients').send({ name: 'Test', dateOfBirth: '1999-01-01' })).status).toBe(403);
  });
});
