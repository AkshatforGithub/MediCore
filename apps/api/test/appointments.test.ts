import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { appointments, notifications, waitlist } from '../src/db/schema.js';
import { as, db, nextWeekday, P, reset, U } from './helpers.js';

beforeEach(reset);

const slot = (hh: number, mm = 0) => {
  const start = nextWeekday(2, hh, mm);
  return { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 30 * 60_000).toISOString() };
};
const book = (body: object, userId: number = U.neha, key?: string) => {
  const r = as(userId).post('/v1/appointments');
  if (key) r.set('idempotency-key', key);
  return r.send(body);
};

describe('booking', () => {
  it('books a free slot and queues confirmations', async () => {
    const res = await book({ patientId: P.john, doctorId: U.asha, ...slot(11), reason: 'Follow-up' });
    expect(res.status).toBe(201);
    const queued = await db.select().from(notifications).where(eq(notifications.template, 'appointment_booked'));
    expect(queued.map((n) => n.channel).sort()).toEqual(['email', 'sms']);
  });

  it('refuses an overlapping booking for the same doctor', async () => {
    expect((await book({ patientId: P.john, doctorId: U.asha, ...slot(11) })).status).toBe(201);
    const res = await book({ patientId: P.arjun, doctorId: U.asha, ...slot(11) });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLOT_TAKEN');
  });

  it('lets two different doctors see patients at the same time', async () => {
    expect((await book({ patientId: P.john, doctorId: U.asha, ...slot(11) })).status).toBe(201);
    expect((await book({ patientId: P.meera, doctorId: U.vikram, ...slot(11) })).status).toBe(201);
  });

  it('allows only one of two simultaneous bookings for the same slot', async () => {
    const results = await Promise.all([
      book({ patientId: P.john, doctorId: U.asha, ...slot(12) }),
      book({ patientId: P.arjun, doctorId: U.asha, ...slot(12) }),
      book({ patientId: P.sara, doctorId: U.asha, ...slot(12) }),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409]);
    const rows = await db.select().from(appointments).where(eq(appointments.startsAt, new Date(slot(12).startsAt)));
    expect(rows).toHaveLength(1);
  });

  it('returns the original booking when a request is retried with the same key', async () => {
    const body = { patientId: P.john, doctorId: U.asha, ...slot(11) };
    const first = await book(body, U.neha, 'retry-key-0001');
    const second = await book(body, U.neha, 'retry-key-0001');
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.meta.replayed).toBe(true);
    expect(second.body.data.id).toBe(first.body.data.id);
  });

  it('rejects a reused key with different details', async () => {
    await book({ patientId: P.john, doctorId: U.asha, ...slot(11) }, U.neha, 'retry-key-0002');
    const res = await book({ patientId: P.john, doctorId: U.asha, ...slot(12) }, U.neha, 'retry-key-0002');
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('rejects times outside working hours, odd slot lengths and the past', async () => {
    expect((await book({ patientId: P.john, doctorId: U.asha, ...slot(15) })).body.error.code).toBe('OUTSIDE_SCHEDULE');
    const s = slot(11, 10);
    expect((await book({ patientId: P.john, doctorId: U.asha, ...s })).body.error.code).toBe('OUTSIDE_SCHEDULE');
    const past = new Date(Date.now() - 86_400_000);
    const res = await book({ patientId: P.john, doctorId: U.asha, startsAt: past.toISOString(), endsAt: new Date(past.getTime() + 1_800_000).toISOString() });
    expect(res.body.error.code).toBe('IN_PAST');
  });

  it('validates the request body', async () => {
    const res = await book({ patientId: 'x', doctorId: U.asha, startsAt: 'tomorrow' });
    expect(res.status).toBe(400);
  });

  it('does not book with someone who is not a doctor', async () => {
    const res = await book({ patientId: P.john, doctorId: U.neha, ...slot(11) });
    expect(res.status).toBe(404);
  });

  it('lets patients book only for themselves', async () => {
    expect((await book({ patientId: P.john, doctorId: U.asha, ...slot(11) }, U.john)).status).toBe(201);
    expect((await book({ patientId: P.sara, doctorId: U.asha, ...slot(12) }, U.john)).status).toBe(403);
  });

  it('hides booked times from the free slot list', async () => {
    const date = slot(11).startsAt.slice(0, 10);
    const before = await as(U.neha).get(`/v1/doctors/${U.asha}/slots?date=${date}`);
    await book({ patientId: P.john, doctorId: U.asha, ...slot(11) });
    const after = await as(U.neha).get(`/v1/doctors/${U.asha}/slots?date=${date}`);
    expect(after.body.data.length).toBe(before.body.data.length - 1);
    expect(after.body.data.map((s: { startsAt: string }) => s.startsAt)).not.toContain(slot(11).startsAt);
  });
});

describe('cancelling and the waitlist', () => {
  it('gives the freed slot to the first patient on the waitlist', async () => {
    const [saraAppt] = await db.select().from(appointments).where(eq(appointments.reason, 'Check-up'));
    const res = await as(U.neha).post(`/v1/appointments/${saraAppt.id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body.data.promoted).toMatchObject({ patientId: P.kabir, doctorId: U.asha });
    const [w] = await db.select().from(waitlist).where(eq(waitlist.patientId, P.kabir));
    expect(w.status).toBe('booked');
  });

  it('refuses to cancel twice', async () => {
    const [a] = await db.select().from(appointments).where(eq(appointments.reason, 'ECG review'));
    const id = a.status === 'no_show' ? (await db.select().from(appointments).where(eq(appointments.status, 'booked')))[0].id : a.id;
    expect((await as(U.neha).post(`/v1/appointments/${id}/cancel`)).status).toBe(200);
    const again = await as(U.neha).post(`/v1/appointments/${id}/cancel`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('hides other patients\' appointments from a patient', async () => {
    const [saraAppt] = await db.select().from(appointments).where(eq(appointments.reason, 'Check-up'));
    expect((await as(U.john).post(`/v1/appointments/${saraAppt.id}/cancel`)).status).toBe(404);
  });
});
