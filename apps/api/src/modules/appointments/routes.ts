import { Router } from 'express';
import { z } from 'zod';
import { and, asc, eq, gte, lt, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../../db/client.js';
import { appointments, patients, users, waitlist } from '../../db/schema.js';
import { actorOf } from '../../lib/actor.js';
import { assertPatientAccess, requireRole } from '../../lib/access.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { idParam } from '../../lib/ids.js';
import { parse } from '../../lib/validate.js';
import { bookAppointment, cancelAppointment, checkIn } from './service.js';

export const appointmentsRouter = Router();
const doctor = alias(users, 'doctor');

const listQuery = z.object({
  doctorId: z.coerce.number().int().positive().optional(),
  patientId: z.coerce.number().int().positive().optional(),
  date: z.iso.date().optional(),
});

appointmentsRouter.get('/appointments', async (req, res) => {
  const actor = actorOf(req);
  const q = parse(listQuery, req.query);
  const filters: SQL[] = [];
  if (actor.role === 'patient') filters.push(eq(appointments.patientId, actor.patientId ?? -1));
  else if (actor.role === 'doctor' && !q.doctorId) filters.push(eq(appointments.doctorId, actor.id));
  if (q.doctorId) filters.push(eq(appointments.doctorId, q.doctorId));
  if (q.patientId) {
    await assertPatientAccess(req, q.patientId, 'demographics', 'list_appointments', { auditAllowed: false });
    filters.push(eq(appointments.patientId, q.patientId));
  }
  if (q.date) {
    const start = new Date(`${q.date}T00:00:00Z`);
    filters.push(gte(appointments.startsAt, start), lt(appointments.startsAt, new Date(start.getTime() + 86_400_000)));
  }
  const rows = await db.select({
    id: appointments.id, patientId: appointments.patientId, patient: patients.name, mrn: patients.mrn,
    doctorId: appointments.doctorId, doctor: doctor.name, startsAt: appointments.startsAt, endsAt: appointments.endsAt,
    status: appointments.status, reason: appointments.reason,
  }).from(appointments)
    .innerJoin(patients, eq(patients.id, appointments.patientId))
    .innerJoin(doctor, eq(doctor.id, appointments.doctorId))
    .where(filters.length ? and(...filters) : undefined)
    .orderBy(asc(appointments.startsAt)).limit(200);
  res.json({ data: rows });
});

const bookSchema = z.object({
  patientId: z.number().int().positive(),
  doctorId: z.number().int().positive(),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
  reason: z.string().trim().max(300).optional(),
});

appointmentsRouter.post('/appointments', requireRole('receptionist', 'doctor', 'admin', 'patient'), async (req, res) => {
  const actor = actorOf(req);
  const body = parse(bookSchema, req.body);
  const key = req.header('idempotency-key') ?? undefined;
  if (key && !/^[\w-]{8,100}$/.test(key)) throw badRequest('Idempotency-Key must be 8-100 letters, digits, - or _');
  if (actor.role === 'patient' && actor.patientId !== body.patientId) {
    await audit(req, { action: 'book_appointment', resourceType: 'appointment', patientId: body.patientId, outcome: 'denied', detail: { reason: 'not_own_record' } });
    throw forbidden('Patients can only book for themselves');
  }
  await assertPatientAccess(req, body.patientId, 'demographics', 'book_appointment', { auditAllowed: false });

  const startsAt = new Date(body.startsAt);
  const endsAt = new Date(body.endsAt);
  if (endsAt <= startsAt) throw badRequest('endsAt must be after startsAt');

  const { appointment, replayed } = await bookAppointment(db, {
    patientId: body.patientId, doctorId: body.doctorId, startsAt, endsAt, reason: body.reason,
    idempotencyKey: key, createdBy: actor.id,
  });
  if (!replayed) {
    await audit(req, { action: 'book_appointment', resourceType: 'appointment', resourceId: appointment.id, patientId: appointment.patientId, outcome: 'allowed' });
  }
  res.status(replayed ? 200 : 201).json({ data: appointment, meta: { replayed } });
});

async function loadForChange(req: Parameters<typeof actorOf>[0], id: number, action: string) {
  const actor = actorOf(req);
  const [a] = await db.select().from(appointments).where(eq(appointments.id, id));
  if (!a) throw notFound('Appointment');
  if (actor.role === 'patient' && actor.patientId !== a.patientId) {
    await audit(req, { action, resourceType: 'appointment', resourceId: id, patientId: a.patientId, outcome: 'denied', detail: { reason: 'not_own_record' } });
    throw notFound('Appointment');
  }
  return a;
}

appointmentsRouter.post('/appointments/:id/cancel', requireRole('receptionist', 'doctor', 'admin', 'patient'), async (req, res) => {
  const id = idParam(req.params.id);
  const a = await loadForChange(req, id, 'cancel_appointment');
  const result = await cancelAppointment(db, id, actorOf(req).id);
  await audit(req, { action: 'cancel_appointment', resourceType: 'appointment', resourceId: id, patientId: a.patientId, outcome: 'allowed',
    detail: result.promoted ? { promotedAppointmentId: result.promoted.id } : undefined });
  res.json({ data: result });
});

appointmentsRouter.post('/appointments/:id/check-in', requireRole('receptionist', 'nurse', 'admin'), async (req, res) => {
  const id = idParam(req.params.id);
  const a = await loadForChange(req, id, 'check_in');
  if (a.startsAt.toISOString().slice(0, 10) !== new Date().toISOString().slice(0, 10)) {
    throw conflict('NOT_TODAY', 'Patients can only be checked in on the day of the appointment');
  }
  const result = await checkIn(db, id);
  await audit(req, { action: 'check_in', resourceType: 'appointment', resourceId: id, patientId: a.patientId, outcome: 'allowed' });
  res.json({ data: result });
});

// Waitlist
const waitQuery = z.object({ doctorId: z.coerce.number().int().positive().optional() });

appointmentsRouter.get('/waitlist', requireRole('receptionist', 'doctor', 'admin'), async (req, res) => {
  const q = parse(waitQuery, req.query);
  const rows = await db.select({
    id: waitlist.id, patientId: waitlist.patientId, patient: patients.name, doctorId: waitlist.doctorId, doctor: doctor.name,
    preferredDate: waitlist.preferredDate, status: waitlist.status, createdAt: waitlist.createdAt,
  }).from(waitlist).innerJoin(patients, eq(patients.id, waitlist.patientId)).innerJoin(doctor, eq(doctor.id, waitlist.doctorId))
    .where(and(eq(waitlist.status, 'waiting'), q.doctorId ? eq(waitlist.doctorId, q.doctorId) : undefined))
    .orderBy(asc(waitlist.createdAt), asc(waitlist.id));
  res.json({ data: rows });
});

const waitSchema = z.object({
  patientId: z.number().int().positive(),
  doctorId: z.number().int().positive(),
  preferredDate: z.iso.date(),
});

appointmentsRouter.post('/waitlist', requireRole('receptionist', 'admin'), async (req, res) => {
  const body = parse(waitSchema, req.body);
  await assertPatientAccess(req, body.patientId, 'demographics', 'join_waitlist', { auditAllowed: false });
  if (body.preferredDate < new Date().toISOString().slice(0, 10)) throw badRequest('Preferred date is in the past');
  const [dup] = await db.select({ id: waitlist.id }).from(waitlist).where(and(eq(waitlist.patientId, body.patientId),
    eq(waitlist.doctorId, body.doctorId), eq(waitlist.preferredDate, body.preferredDate), eq(waitlist.status, 'waiting')));
  if (dup) throw conflict('ALREADY_WAITING', 'Patient is already on the waitlist for that day');
  const [row] = await db.insert(waitlist).values(body).returning();
  res.status(201).json({ data: row });
});
