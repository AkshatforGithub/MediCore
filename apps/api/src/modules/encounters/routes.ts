import { Router, type Request } from 'express';
import { z } from 'zod';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { appointments, diagnoses, encounters, labOrders, labResults, patients, prescriptions, users } from '../../db/schema.js';
import { actorOf } from '../../lib/actor.js';
import { assertPatientAccess, requireRole } from '../../lib/access.js';
import { audit } from '../../lib/audit.js';
import { conflict, notFound } from '../../lib/errors.js';
import { idParam } from '../../lib/ids.js';
import { assertTransition, type TransitionMap } from '../../lib/transitions.js';
import { parse } from '../../lib/validate.js';
import { LAB_TESTS } from '../labs/catalog.js';

export const encountersRouter = Router();

type EncStatus = 'scheduled' | 'in_progress' | 'completed';
const ENCOUNTER_FLOW: TransitionMap<EncStatus> = { scheduled: ['in_progress'], in_progress: ['completed'], completed: [] };

type RxStatus = 'draft' | 'active' | 'completed' | 'cancelled';
export const PRESCRIPTION_FLOW: TransitionMap<RxStatus> = {
  draft: ['active', 'cancelled'], active: ['completed', 'cancelled'], completed: [], cancelled: [],
};

async function loadEncounter(req: Request, id: number, action: string) {
  const [e] = await db.select().from(encounters).where(eq(encounters.id, id));
  if (!e) throw notFound('Encounter');
  await assertPatientAccess(req, e.patientId, 'clinical', action, { resourceType: 'encounter', resourceId: id });
  return e;
}

function assertOpen(e: { status: EncStatus }) {
  if (e.status === 'completed') throw conflict('ENCOUNTER_CLOSED', 'This encounter is completed and can no longer be changed');
}

const createSchema = z.object({
  patientId: z.number().int().positive(),
  appointmentId: z.number().int().positive().optional(),
  reason: z.string().trim().max(300).optional(),
});

encountersRouter.post('/encounters', requireRole('doctor'), async (req, res) => {
  const actor = actorOf(req);
  const body = parse(createSchema, req.body);
  await assertPatientAccess(req, body.patientId, 'clinical', 'create_encounter');
  if (body.appointmentId) {
    const [a] = await db.select().from(appointments).where(eq(appointments.id, body.appointmentId));
    if (!a || a.patientId !== body.patientId) throw conflict('APPOINTMENT_MISMATCH', 'Appointment does not belong to this patient');
  }
  const [e] = await db.insert(encounters).values({ ...body, doctorId: actor.id }).returning();
  await audit(req, { action: 'create_encounter', resourceType: 'encounter', resourceId: e.id, patientId: e.patientId, outcome: 'allowed' });
  res.status(201).json({ data: e });
});

encountersRouter.get('/encounters', requireRole('doctor', 'nurse', 'admin'), async (req, res) => {
  const actor = actorOf(req);
  const rows = await db.select({
    id: encounters.id, patientId: encounters.patientId, patient: patients.name, status: encounters.status,
    reason: encounters.reason, createdAt: encounters.createdAt,
  }).from(encounters).innerJoin(patients, eq(patients.id, encounters.patientId))
    .where(actor.role === 'doctor' ? eq(encounters.doctorId, actor.id) : undefined)
    .orderBy(asc(encounters.status), asc(encounters.createdAt)).limit(100);
  res.json({ data: rows });
});

encountersRouter.get('/encounters/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const e = await loadEncounter(req, id, 'view_encounter');
  const [[p], [doc], dx, rx, labs] = await Promise.all([
    db.select({ id: patients.id, name: patients.name, mrn: patients.mrn, dateOfBirth: patients.dateOfBirth }).from(patients).where(eq(patients.id, e.patientId)),
    db.select({ name: users.name }).from(users).where(eq(users.id, e.doctorId)),
    db.select().from(diagnoses).where(eq(diagnoses.encounterId, id)).orderBy(asc(diagnoses.id)),
    db.select().from(prescriptions).where(eq(prescriptions.encounterId, id)).orderBy(asc(prescriptions.id)),
    db.select({ id: labOrders.id, testCode: labOrders.testCode, status: labOrders.status, orderedAt: labOrders.orderedAt,
      value: labResults.value, unit: labResults.unit, flag: labResults.flag })
      .from(labOrders).leftJoin(labResults, eq(labResults.labOrderId, labOrders.id))
      .where(eq(labOrders.encounterId, id)).orderBy(asc(labOrders.id)),
  ]);
  res.json({ data: { ...e, patient: p, doctor: doc?.name, diagnoses: dx, prescriptions: rx, labOrders: labs } });
});

const transitionSchema = z.object({ to: z.enum(['in_progress', 'completed']) });

encountersRouter.post('/encounters/:id/transition', requireRole('doctor'), async (req, res) => {
  const id = idParam(req.params.id);
  const { to } = parse(transitionSchema, req.body);
  const e = await loadEncounter(req, id, 'update_encounter');
  assertTransition(ENCOUNTER_FLOW, e.status, to, 'encounter');
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(encounters).set({
      status: to, ...(to === 'in_progress' ? { startedAt: new Date() } : { endedAt: new Date() }),
    }).where(and(eq(encounters.id, id), eq(encounters.status, e.status))).returning();
    if (!row) throw conflict('STALE_STATE', 'Encounter was changed by someone else, reload and try again');
    if (to === 'completed' && e.appointmentId) {
      await tx.update(appointments).set({ status: 'completed' }).where(eq(appointments.id, e.appointmentId));
    }
    return row;
  });
  await audit(req, { action: `encounter_${to}`, resourceType: 'encounter', resourceId: id, patientId: e.patientId, outcome: 'allowed' });
  res.json({ data: updated });
});

const notesSchema = z.object({ notes: z.string().max(10_000) });

encountersRouter.patch('/encounters/:id/notes', requireRole('doctor'), async (req, res) => {
  const id = idParam(req.params.id);
  const { notes } = parse(notesSchema, req.body);
  const e = await loadEncounter(req, id, 'update_encounter_notes');
  assertOpen(e);
  const [row] = await db.update(encounters).set({ notes }).where(eq(encounters.id, id)).returning();
  res.json({ data: row });
});

const dxSchema = z.object({
  code: z.string().trim().regex(/^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$/, 'Use an ICD-10 code such as I20.9'),
  description: z.string().trim().min(2).max(300),
});

encountersRouter.post('/encounters/:id/diagnoses', requireRole('doctor'), async (req, res) => {
  const id = idParam(req.params.id);
  const body = parse(dxSchema, req.body);
  const e = await loadEncounter(req, id, 'add_diagnosis');
  assertOpen(e);
  const [row] = await db.insert(diagnoses).values({ encounterId: id, ...body }).returning();
  await audit(req, { action: 'add_diagnosis', resourceType: 'diagnosis', resourceId: row.id, patientId: e.patientId, outcome: 'allowed' });
  res.status(201).json({ data: row });
});

const rxSchema = z.object({
  medication: z.string().trim().min(2).max(120),
  dose: z.string().trim().regex(/^\d+(\.\d+)?\s?(mg|mcg|g|ml|units?)$/i, 'Dose must look like "20 mg"'),
  frequency: z.string().trim().min(3).max(60),
});

encountersRouter.post('/encounters/:id/prescriptions', requireRole('doctor'), async (req, res) => {
  const id = idParam(req.params.id);
  const body = parse(rxSchema, req.body);
  const e = await loadEncounter(req, id, 'create_prescription');
  assertOpen(e);
  const [dupe] = await db.select({ id: prescriptions.id }).from(prescriptions).where(and(
    eq(prescriptions.patientId, e.patientId), eq(prescriptions.medication, body.medication), eq(prescriptions.status, 'active')));
  if (dupe) throw conflict('DUPLICATE_ACTIVE_PRESCRIPTION', `${body.medication} is already active for this patient`);
  const [row] = await db.insert(prescriptions).values({ ...body, encounterId: id, patientId: e.patientId, prescribedBy: actorOf(req).id }).returning();
  await audit(req, { action: 'create_prescription', resourceType: 'prescription', resourceId: row.id, patientId: e.patientId, outcome: 'allowed' });
  res.status(201).json({ data: row });
});

const rxTransition = z.object({ to: z.enum(['active', 'completed', 'cancelled']) });

encountersRouter.post('/prescriptions/:id/transition', requireRole('doctor'), async (req, res) => {
  const id = idParam(req.params.id);
  const { to } = parse(rxTransition, req.body);
  const [rx] = await db.select().from(prescriptions).where(eq(prescriptions.id, id));
  if (!rx) throw notFound('Prescription');
  await assertPatientAccess(req, rx.patientId, 'clinical', 'update_prescription', { resourceType: 'prescription', resourceId: id });
  assertTransition(PRESCRIPTION_FLOW, rx.status, to, 'prescription');
  if (to === 'active') {
    const [dupe] = await db.select({ id: prescriptions.id }).from(prescriptions).where(and(
      eq(prescriptions.patientId, rx.patientId), eq(prescriptions.medication, rx.medication), eq(prescriptions.status, 'active')));
    if (dupe) throw conflict('DUPLICATE_ACTIVE_PRESCRIPTION', `${rx.medication} is already active for this patient`);
  }
  const [row] = await db.update(prescriptions).set({ status: to })
    .where(and(eq(prescriptions.id, id), eq(prescriptions.status, rx.status))).returning();
  if (!row) throw conflict('STALE_STATE', 'Prescription was changed by someone else, reload and try again');
  await audit(req, { action: `prescription_${to}`, resourceType: 'prescription', resourceId: id, patientId: rx.patientId, outcome: 'allowed' });
  res.json({ data: row });
});

const labOrderSchema = z.object({ testCode: z.string().refine((c) => c in LAB_TESTS, 'Unknown lab test') });

encountersRouter.post('/encounters/:id/lab-orders', requireRole('doctor'), async (req, res) => {
  const id = idParam(req.params.id);
  const { testCode } = parse(labOrderSchema, req.body);
  const e = await loadEncounter(req, id, 'order_lab');
  assertOpen(e);
  const [row] = await db.insert(labOrders).values({ encounterId: id, patientId: e.patientId, testCode, orderedBy: actorOf(req).id }).returning();
  await audit(req, { action: 'order_lab', resourceType: 'lab_order', resourceId: row.id, patientId: e.patientId, outcome: 'allowed' });
  res.status(201).json({ data: row });
});
