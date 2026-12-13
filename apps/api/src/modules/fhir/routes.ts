import { Router, type Response } from 'express';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { appointments, consents, encounters, labOrders, labResults, patients } from '../../db/schema.js';
import { assertPatientAccess, requireRole } from '../../lib/access.js';
import { audit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { idParam } from '../../lib/ids.js';
import { toFhirAppointment, toFhirEncounter, toFhirObservation, toFhirPatient } from './mappers.js';

export const fhirRouter = Router();

const send = (res: Response, body: unknown, status = 200) => res.status(status).type('application/fhir+json').send(JSON.stringify(body));
const notFoundOutcome = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);

fhirRouter.get('/Patient/:id', async (req, res) => {
  const id = idParam(req.params.id);
  await assertPatientAccess(req, id, 'demographics', 'fhir_read_patient', { resourceType: 'fhir_patient', auditAllowed: true });
  const [p] = await db.select().from(patients).where(eq(patients.id, id));
  send(res, toFhirPatient(p));
});

fhirRouter.get('/Appointment/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const [a] = await db.select().from(appointments).where(eq(appointments.id, id));
  if (!a) throw notFoundOutcome('Appointment');
  await assertPatientAccess(req, a.patientId, 'demographics', 'fhir_read_appointment', { resourceType: 'fhir_appointment', resourceId: id, auditAllowed: true });
  send(res, toFhirAppointment(a));
});

fhirRouter.get('/Encounter/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const [e] = await db.select().from(encounters).where(eq(encounters.id, id));
  if (!e) throw notFoundOutcome('Encounter');
  await assertPatientAccess(req, e.patientId, 'clinical', 'fhir_read_encounter', { resourceType: 'fhir_encounter', resourceId: id });
  send(res, toFhirEncounter(e));
});

fhirRouter.get('/Observation/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const [row] = await db.select({ o: labOrders, r: labResults }).from(labResults)
    .innerJoin(labOrders, eq(labOrders.id, labResults.labOrderId)).where(eq(labResults.id, id));
  if (!row) throw notFoundOutcome('Observation');
  await assertPatientAccess(req, row.o.patientId, 'clinical', 'fhir_read_observation', { resourceType: 'fhir_observation', resourceId: id });
  send(res, toFhirObservation(row.o, row.r));
});

const fhirPatientIn = z.object({
  resourceType: z.literal('Patient'),
  identifier: z.array(z.object({ system: z.string().optional(), value: z.string() })).optional(),
  name: z.array(z.object({ text: z.string().optional(), family: z.string().optional(), given: z.array(z.string()).optional() })).min(1),
  gender: z.enum(['male', 'female', 'other', 'unknown']).optional(),
  birthDate: z.iso.date(),
  telecom: z.array(z.object({ system: z.string(), value: z.string() })).optional(),
});

/** Imports a FHIR Patient resource as a new MediCore patient. */
fhirRouter.post('/Patient', requireRole('receptionist', 'admin'), async (req, res) => {
  const r = fhirPatientIn.safeParse(req.body);
  if (!r.success) {
    return res.status(400).type('application/fhir+json').send(JSON.stringify({
      resourceType: 'OperationOutcome',
      issue: r.error.issues.map((i) => ({ severity: 'error', code: 'invalid', diagnostics: `${i.path.join('.')}: ${i.message}` })),
    }));
  }
  const f = r.data;
  const n = f.name[0];
  const name = (n.text ?? [...(n.given ?? []), n.family ?? ''].join(' ')).trim();
  if (name.length < 2) throw new AppError(400, 'VALIDATION_ERROR', 'Patient name is required');
  const created = await db.transaction(async (tx) => {
    const [ins] = await tx.insert(patients).values({
      mrn: `TMP-${req.id}`.slice(0, 20), name, dateOfBirth: f.birthDate,
      sex: f.gender && f.gender !== 'unknown' ? f.gender : null,
      phone: f.telecom?.find((t) => t.system === 'phone')?.value,
      email: f.telecom?.find((t) => t.system === 'email')?.value,
    }).returning();
    const [p] = await tx.update(patients).set({ mrn: `MC-${1000 + ins.id}` }).where(eq(patients.id, ins.id)).returning();
    await tx.insert(consents).values([
      { patientId: p.id, scope: 'treatment', status: 'granted' },
      { patientId: p.id, scope: 'data_sharing', status: 'revoked' },
      { patientId: p.id, scope: 'ai_processing', status: 'revoked' },
    ]);
    await audit(req, { action: 'fhir_import_patient', resourceType: 'patient', resourceId: p.id, patientId: p.id, outcome: 'allowed' }, tx);
    return p;
  });
  res.setHeader('Location', `/v1/fhir/Patient/${created.id}`);
  send(res, toFhirPatient(created), 201);
});
