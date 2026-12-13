import { and, asc, eq, gt, inArray, lt } from 'drizzle-orm';
import type { DB, Executor } from '../../db/client.js';
import { appointments, encounters, patients, providerSchedules, users, waitlist } from '../../db/schema.js';
import { conflict, notFound } from '../../lib/errors.js';
import { assertTransition, type TransitionMap } from '../../lib/transitions.js';
import { enqueue } from '../notifications/outbox.js';

type ApptStatus = 'booked' | 'checked_in' | 'completed' | 'cancelled' | 'no_show';
export const APPOINTMENT_FLOW: TransitionMap<ApptStatus> = {
  booked: ['checked_in', 'cancelled', 'no_show'],
  checked_in: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  no_show: [],
};

const ACTIVE: ApptStatus[] = ['booked', 'checked_in'];
const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

async function requireDoctor(exec: Executor, doctorId: number) {
  const [d] = await exec.select({ id: users.id, role: users.role, name: users.name }).from(users).where(eq(users.id, doctorId));
  if (!d || d.role !== 'doctor') throw notFound('Doctor');
  return d;
}

/** Free slots for a doctor on a UTC date, from their weekly schedule minus active bookings and past times. */
export async function availableSlots(exec: Executor, doctorId: number, date: string) {
  await requireDoctor(exec, doctorId);
  const day = new Date(`${date}T00:00:00Z`);
  const sched = await exec.select().from(providerSchedules)
    .where(and(eq(providerSchedules.doctorId, doctorId), eq(providerSchedules.weekday, day.getUTCDay())));
  if (!sched.length) return [];

  const dayEnd = new Date(day.getTime() + 86_400_000);
  const booked = await exec.select({ s: appointments.startsAt, e: appointments.endsAt }).from(appointments)
    .where(and(eq(appointments.doctorId, doctorId), inArray(appointments.status, ACTIVE),
      lt(appointments.startsAt, dayEnd), gt(appointments.endsAt, day)));

  const now = Date.now();
  const slots: { startsAt: string; endsAt: string }[] = [];
  for (const s of sched) {
    for (let m = toMinutes(s.startTime); m + s.slotMinutes <= toMinutes(s.endTime); m += s.slotMinutes) {
      const start = new Date(day.getTime() + m * 60_000);
      const end = new Date(start.getTime() + s.slotMinutes * 60_000);
      if (start.getTime() <= now) continue;
      if (booked.some((b) => b.s < end && b.e > start)) continue;
      slots.push({ startsAt: start.toISOString(), endsAt: end.toISOString() });
    }
  }
  return slots;
}

/** Throws unless [start,end) is a whole slot inside the doctor's working hours. */
async function assertWithinSchedule(exec: Executor, doctorId: number, start: Date, end: Date) {
  const sched = await exec.select().from(providerSchedules)
    .where(and(eq(providerSchedules.doctorId, doctorId), eq(providerSchedules.weekday, start.getUTCDay())));
  const startMin = start.getUTCHours() * 60 + start.getUTCMinutes();
  const len = (end.getTime() - start.getTime()) / 60_000;
  const ok = start.toISOString().slice(0, 10) === end.toISOString().slice(0, 10) && sched.some((s) =>
    startMin >= toMinutes(s.startTime) && startMin + len <= toMinutes(s.endTime)
    && (startMin - toMinutes(s.startTime)) % s.slotMinutes === 0 && len === s.slotMinutes);
  if (!ok) throw conflict('OUTSIDE_SCHEDULE', 'The doctor is not available at that time');
}

function isOverlapError(err: unknown) {
  let e: unknown = err;
  while (e && typeof e === 'object') {
    const o = e as { code?: string; constraint?: string; cause?: unknown };
    if (o.code === '23P01' || o.constraint === 'appointments_no_overlap') return true;
    e = o.cause;
  }
  return false;
}

export interface BookInput {
  patientId: number; doctorId: number; startsAt: Date; endsAt: Date; reason?: string;
  idempotencyKey?: string; createdBy: number;
}

/**
 * Books a slot. The database exclusion constraint is the final guard against double booking,
 * so two concurrent requests for the same slot cannot both succeed.
 * Repeating a request with the same idempotency key returns the original booking.
 */
export async function bookAppointment(db: DB, input: BookInput) {
  if (input.idempotencyKey) {
    const [existing] = await db.select().from(appointments).where(eq(appointments.idempotencyKey, input.idempotencyKey));
    if (existing) {
      if (existing.patientId !== input.patientId || existing.doctorId !== input.doctorId
        || existing.startsAt.getTime() !== input.startsAt.getTime()) {
        throw conflict('IDEMPOTENCY_KEY_REUSED', 'This idempotency key was already used for a different booking');
      }
      return { appointment: existing, replayed: true };
    }
  }
  if (input.startsAt.getTime() <= Date.now()) throw conflict('IN_PAST', 'Cannot book a time in the past');
  const doctor = await requireDoctor(db, input.doctorId);
  await assertWithinSchedule(db, input.doctorId, input.startsAt, input.endsAt);

  try {
    const appointment = await db.transaction(async (tx) => {
      const [a] = await tx.insert(appointments).values({
        patientId: input.patientId, doctorId: input.doctorId, startsAt: input.startsAt, endsAt: input.endsAt,
        reason: input.reason, idempotencyKey: input.idempotencyKey, createdBy: input.createdBy,
      }).returning();
      const [p] = await tx.select({ email: patients.email, phone: patients.phone, name: patients.name }).from(patients).where(eq(patients.id, input.patientId));
      const payload = { patient: p.name, doctor: doctor.name, startsAt: a.startsAt.toISOString() };
      await enqueue(tx, { channel: 'email', recipient: p.email, template: 'appointment_booked', payload, dedupeKey: `appt-${a.id}-booked-email` });
      await enqueue(tx, { channel: 'sms', recipient: p.phone, template: 'appointment_booked', payload, dedupeKey: `appt-${a.id}-booked-sms` });
      return a;
    });
    return { appointment, replayed: false };
  } catch (err) {
    if (isOverlapError(err)) {
      throw conflict('SLOT_TAKEN', `${doctor.name} already has an appointment at that time`);
    }
    // A concurrent retry with the same idempotency key won the race: return its booking.
    if (input.idempotencyKey && JSON.stringify(err).includes('appointments_idempotency_key_unique')) {
      const [existing] = await db.select().from(appointments).where(eq(appointments.idempotencyKey, input.idempotencyKey));
      if (existing) return { appointment: existing, replayed: true };
    }
    throw err;
  }
}

/** Cancels and offers the freed slot to the first patient waiting for that doctor on that day. */
export async function cancelAppointment(db: DB, id: number, actorId: number) {
  return db.transaction(async (tx) => {
    const [a] = await tx.select().from(appointments).where(eq(appointments.id, id)).for('update');
    if (!a) throw notFound('Appointment');
    assertTransition(APPOINTMENT_FLOW, a.status, 'cancelled', 'appointment');
    const [cancelled] = await tx.update(appointments).set({ status: 'cancelled' }).where(eq(appointments.id, id)).returning();

    let promoted = null;
    const date = a.startsAt.toISOString().slice(0, 10);
    if (a.startsAt.getTime() > Date.now()) {
      const [next] = await tx.select().from(waitlist)
        .where(and(eq(waitlist.doctorId, a.doctorId), eq(waitlist.status, 'waiting'), eq(waitlist.preferredDate, date)))
        .orderBy(asc(waitlist.createdAt), asc(waitlist.id)).limit(1).for('update', { skipLocked: true });
      if (next) {
        const [b] = await tx.insert(appointments).values({
          patientId: next.patientId, doctorId: a.doctorId, startsAt: a.startsAt, endsAt: a.endsAt,
          reason: 'Booked from waitlist', createdBy: actorId,
        }).returning();
        await tx.update(waitlist).set({ status: 'booked', appointmentId: b.id }).where(eq(waitlist.id, next.id));
        const [p] = await tx.select({ email: patients.email, phone: patients.phone, name: patients.name }).from(patients).where(eq(patients.id, next.patientId));
        await enqueue(tx, { channel: 'sms', recipient: p.phone, template: 'waitlist_booked', payload: { patient: p.name, startsAt: b.startsAt.toISOString() }, dedupeKey: `appt-${b.id}-waitlist-sms` });
        promoted = b;
      }
    }
    return { appointment: cancelled, promoted };
  });
}

/** Check-in opens the encounter for the visit. */
export async function checkIn(db: DB, id: number) {
  return db.transaction(async (tx) => {
    const [a] = await tx.select().from(appointments).where(eq(appointments.id, id)).for('update');
    if (!a) throw notFound('Appointment');
    assertTransition(APPOINTMENT_FLOW, a.status, 'checked_in', 'appointment');
    const [updated] = await tx.update(appointments).set({ status: 'checked_in' }).where(eq(appointments.id, id)).returning();
    const [enc] = await tx.insert(encounters).values({
      patientId: a.patientId, doctorId: a.doctorId, appointmentId: a.id, reason: a.reason, status: 'scheduled',
    }).onConflictDoNothing({ target: encounters.appointmentId }).returning();
    return { appointment: updated, encounter: enc ?? null };
  });
}
