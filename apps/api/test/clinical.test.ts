import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { labOrders, notifications, prescriptions } from '../src/db/schema.js';
import { as, db, P, reset, U } from './helpers.js';

beforeEach(reset);

async function openEncounter() {
  const res = await as(U.asha).post('/v1/encounters').send({ patientId: P.john, reason: 'Review' });
  expect(res.status).toBe(201);
  await as(U.asha).post(`/v1/encounters/${res.body.data.id}/transition`).send({ to: 'in_progress' });
  return res.body.data.id as number;
}

describe('encounters', () => {
  it('moves through scheduled, in progress and completed only in order', async () => {
    const res = await as(U.asha).post('/v1/encounters').send({ patientId: P.john });
    const id = res.body.data.id;
    const skip = await as(U.asha).post(`/v1/encounters/${id}/transition`).send({ to: 'completed' });
    expect(skip.status).toBe(409);
    expect(skip.body.error.code).toBe('INVALID_TRANSITION');
    expect((await as(U.asha).post(`/v1/encounters/${id}/transition`).send({ to: 'in_progress' })).status).toBe(200);
    expect((await as(U.asha).post(`/v1/encounters/${id}/transition`).send({ to: 'completed' })).status).toBe(200);
  });

  it('locks a completed encounter', async () => {
    const id = await openEncounter();
    await as(U.asha).post(`/v1/encounters/${id}/transition`).send({ to: 'completed' });
    const res = await as(U.asha).post(`/v1/encounters/${id}/diagnoses`).send({ code: 'I10', description: 'Hypertension' });
    expect(res.body.error.code).toBe('ENCOUNTER_CLOSED');
  });

  it('checks diagnosis codes', async () => {
    const id = await openEncounter();
    expect((await as(U.asha).post(`/v1/encounters/${id}/diagnoses`).send({ code: 'BAD', description: 'x y' })).status).toBe(400);
    expect((await as(U.asha).post(`/v1/encounters/${id}/diagnoses`).send({ code: 'I10', description: 'Hypertension' })).status).toBe(201);
  });

  it('does not let a doctor open an encounter for a patient they do not treat', async () => {
    expect((await as(U.vikram).post('/v1/encounters').send({ patientId: P.john })).status).toBe(403);
  });

  it('does not let a nurse write clinical records', async () => {
    const id = await openEncounter();
    expect((await as(U.ravi).post(`/v1/encounters/${id}/diagnoses`).send({ code: 'I10', description: 'Hypertension' })).status).toBe(403);
    expect((await as(U.ravi).get(`/v1/encounters/${id}`)).status).toBe(200);
  });
});

describe('prescriptions', () => {
  it('rejects a malformed dose', async () => {
    const id = await openEncounter();
    const res = await as(U.asha).post(`/v1/encounters/${id}/prescriptions`).send({ medication: 'Metformin', dose: 'lots', frequency: 'Twice daily' });
    expect(res.status).toBe(400);
  });

  it('blocks a second active prescription for the same medicine', async () => {
    const id = await openEncounter();
    const res = await as(U.asha).post(`/v1/encounters/${id}/prescriptions`).send({ medication: 'Atorvastatin', dose: '40 mg', frequency: 'Once nightly' });
    expect(res.body.error.code).toBe('DUPLICATE_ACTIVE_PRESCRIPTION');
  });

  it('only allows valid status changes', async () => {
    const [aspirin] = await db.select().from(prescriptions).where(eq(prescriptions.medication, 'Aspirin'));
    expect((await as(U.asha).post(`/v1/prescriptions/${aspirin.id}/transition`).send({ to: 'completed' })).status).toBe(409);
    expect((await as(U.asha).post(`/v1/prescriptions/${aspirin.id}/transition`).send({ to: 'active' })).status).toBe(200);
    expect((await as(U.asha).post(`/v1/prescriptions/${aspirin.id}/transition`).send({ to: 'completed' })).status).toBe(200);
    const back = await as(U.asha).post(`/v1/prescriptions/${aspirin.id}/transition`).send({ to: 'active' });
    expect(back.body.error.code).toBe('INVALID_TRANSITION');
  });
});

describe('lab orders and results', () => {
  it('rejects an unknown test', async () => {
    const id = await openEncounter();
    expect((await as(U.asha).post(`/v1/encounters/${id}/lab-orders`).send({ testCode: 'XYZ' })).status).toBe(400);
  });

  it('needs the sample collected before a result is entered', async () => {
    const [trop] = await db.select().from(labOrders).where(eq(labOrders.testCode, 'TROP'));
    const res = await as(U.imran).post(`/v1/lab-orders/${trop.id}/result`).send({ value: 8, unit: 'ng/L' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('checks units and plausible values, then flags the result', async () => {
    const [trop] = await db.select().from(labOrders).where(eq(labOrders.testCode, 'TROP'));
    expect((await as(U.imran).post(`/v1/lab-orders/${trop.id}/collect`)).status).toBe(200);

    const wrongUnit = await as(U.imran).post(`/v1/lab-orders/${trop.id}/result`).send({ value: 8, unit: 'mg' });
    expect(wrongUnit.status).toBe(400);
    expect(wrongUnit.body.error.message).toMatch(/not valid/);

    const absurd = await as(U.imran).post(`/v1/lab-orders/${trop.id}/result`).send({ value: -5, unit: 'ng/L' });
    expect(absurd.status).toBe(400);

    const ok = await as(U.imran).post(`/v1/lab-orders/${trop.id}/result`).send({ value: 42, unit: 'ng/L' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.flag).toBe('high');
    const notes = await db.select().from(notifications).where(eq(notifications.template, 'lab_result_ready'));
    expect(notes).toHaveLength(1);

    const twice = await as(U.imran).post(`/v1/lab-orders/${trop.id}/result`).send({ value: 40, unit: 'ng/L' });
    expect(twice.status).toBe(409);
  });

  it('keeps the lab worklist away from billing staff', async () => {
    expect((await as(U.priya).get('/v1/lab-orders')).status).toBe(403);
    const res = await as(U.imran).get('/v1/lab-orders');
    expect(res.body.data.every((o: { status: string }) => ['ordered', 'collected'].includes(o.status))).toBe(true);
  });
});
