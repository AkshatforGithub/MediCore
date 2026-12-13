import { Router } from 'express';
import { z } from 'zod';
import { and, asc, count, desc, eq, ilike, inArray, or, type SQL } from 'drizzle-orm';
import { db } from '../../db/client.js';
import {
  consents, diagnoses, encounters, invoices, labOrders, labResults, patients, prescriptions, users,
} from '../../db/schema.js';
import { actorOf } from '../../lib/actor.js';
import { assertPatientAccess, clinicallyAccessiblePatientIds, requireRole } from '../../lib/access.js';
import { audit } from '../../lib/audit.js';
import { conflict } from '../../lib/errors.js';
import { idParam } from '../../lib/ids.js';
import { pageParams, paged } from '../../lib/pagination.js';
import { parse } from '../../lib/validate.js';

export const patientsRouter = Router();

const patientCols = {
  id: patients.id, mrn: patients.mrn, name: patients.name, dateOfBirth: patients.dateOfBirth, sex: patients.sex,
  phone: patients.phone, email: patients.email, primaryDoctorId: patients.primaryDoctorId, primaryDoctor: users.name,
};

patientsRouter.get('/', async (req, res) => {
  const actor = actorOf(req);
  const { page, pageSize, limit, offset } = pageParams(req.query);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

  const filters: SQL[] = [];
  if (q) filters.push(or(ilike(patients.name, `%${q}%`), ilike(patients.mrn, `%${q}%`))!);
  if (actor.role === 'doctor' || actor.role === 'nurse' || actor.role === 'patient') {
    const ids = await clinicallyAccessiblePatientIds(actor);
    if (ids !== 'all') filters.push(inArray(patients.id, ids.length ? ids : [-1]));
  }
  const where = filters.length ? and(...filters) : undefined;
  const [rows, [{ total }]] = await Promise.all([
    db.select(patientCols).from(patients).leftJoin(users, eq(users.id, patients.primaryDoctorId))
      .where(where).orderBy(asc(patients.mrn)).limit(limit).offset(offset),
    db.select({ total: count() }).from(patients).where(where),
  ]);
  res.json(paged(rows, total, page, pageSize));
});

const createSchema = z.object({
  name: z.string().trim().min(2).max(120),
  dateOfBirth: z.iso.date().refine((d) => new Date(d) <= new Date(), 'Date of birth cannot be in the future'),
  sex: z.enum(['male', 'female', 'other']).optional(),
  phone: z.string().trim().regex(/^\+?[0-9 -]{7,20}$/, 'Invalid phone number').optional(),
  email: z.email().optional(),
  primaryDoctorId: z.number().int().positive().optional(),
  consents: z.object({
    treatment: z.boolean().default(true),
    dataSharing: z.boolean().default(false),
    aiProcessing: z.boolean().default(false),
  }).default({ treatment: true, dataSharing: false, aiProcessing: false }),
});

patientsRouter.post('/', requireRole('receptionist', 'admin'), async (req, res) => {
  const body = parse(createSchema, req.body);
  if (body.primaryDoctorId) {
    const [d] = await db.select({ role: users.role }).from(users).where(eq(users.id, body.primaryDoctorId));
    if (d?.role !== 'doctor') throw conflict('INVALID_DOCTOR', 'Primary doctor must be a doctor');
  }
  const created = await db.transaction(async (tx) => {
    const [inserted] = await tx.insert(patients).values({
      mrn: `TMP-${req.id}`.slice(0, 20), name: body.name, dateOfBirth: body.dateOfBirth, sex: body.sex,
      phone: body.phone, email: body.email, primaryDoctorId: body.primaryDoctorId,
    }).returning();
    const [p] = await tx.update(patients).set({ mrn: `MC-${1000 + inserted.id}` }).where(eq(patients.id, inserted.id)).returning();
    await tx.insert(consents).values([
      { patientId: p.id, scope: 'treatment', status: body.consents.treatment ? 'granted' : 'revoked', updatedBy: req.actor!.id },
      { patientId: p.id, scope: 'data_sharing', status: body.consents.dataSharing ? 'granted' : 'revoked', updatedBy: req.actor!.id },
      { patientId: p.id, scope: 'ai_processing', status: body.consents.aiProcessing ? 'granted' : 'revoked', updatedBy: req.actor!.id },
    ]);
    await audit(req, { action: 'register_patient', resourceType: 'patient', resourceId: p.id, patientId: p.id, outcome: 'allowed' }, tx);
    return p;
  });
  res.status(201).json({ data: created });
});

patientsRouter.get('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  await assertPatientAccess(req, id, 'demographics', 'view_patient', { auditAllowed: true });
  const [p] = await db.select(patientCols).from(patients).leftJoin(users, eq(users.id, patients.primaryDoctorId)).where(eq(patients.id, id));
  res.json({ data: p });
});

const updateSchema = z.object({
  phone: z.string().trim().regex(/^\+?[0-9 -]{7,20}$/, 'Invalid phone number').optional(),
  email: z.email().optional(),
  primaryDoctorId: z.number().int().positive().optional(),
}).refine((v) => Object.keys(v).length > 0, 'Nothing to update');

patientsRouter.patch('/:id', requireRole('receptionist', 'admin'), async (req, res) => {
  const id = idParam(req.params.id);
  const body = parse(updateSchema, req.body);
  await assertPatientAccess(req, id, 'demographics', 'update_patient', { auditAllowed: true });
  const [p] = await db.update(patients).set(body).where(eq(patients.id, id)).returning();
  res.json({ data: p });
});

/** Full clinical record: encounters with diagnoses, prescriptions, lab orders and results. */
patientsRouter.get('/:id/record', async (req, res) => {
  const id = idParam(req.params.id);
  await assertPatientAccess(req, id, 'clinical', 'view_clinical_record');

  const [encs, dx, rx, labs] = await Promise.all([
    db.select({ id: encounters.id, status: encounters.status, reason: encounters.reason, notes: encounters.notes,
      startedAt: encounters.startedAt, endedAt: encounters.endedAt, createdAt: encounters.createdAt, doctor: users.name })
      .from(encounters).leftJoin(users, eq(users.id, encounters.doctorId))
      .where(eq(encounters.patientId, id)).orderBy(desc(encounters.createdAt)),
    db.select({ id: diagnoses.id, encounterId: diagnoses.encounterId, code: diagnoses.code, description: diagnoses.description })
      .from(diagnoses).innerJoin(encounters, eq(encounters.id, diagnoses.encounterId)).where(eq(encounters.patientId, id)),
    db.select().from(prescriptions).where(eq(prescriptions.patientId, id)).orderBy(desc(prescriptions.createdAt)),
    db.select({ id: labOrders.id, encounterId: labOrders.encounterId, testCode: labOrders.testCode, status: labOrders.status,
      orderedAt: labOrders.orderedAt, resultedAt: labOrders.resultedAt, value: labResults.value, unit: labResults.unit,
      refLow: labResults.refLow, refHigh: labResults.refHigh, flag: labResults.flag })
      .from(labOrders).leftJoin(labResults, eq(labResults.labOrderId, labOrders.id))
      .where(eq(labOrders.patientId, id)).orderBy(desc(labOrders.orderedAt)),
  ]);
  res.json({ data: { encounters: encs, diagnoses: dx, prescriptions: rx, labs } });
});

patientsRouter.get('/:id/invoices', async (req, res) => {
  const id = idParam(req.params.id);
  await assertPatientAccess(req, id, 'billing', 'view_invoices');
  const rows = await db.select().from(invoices).where(eq(invoices.patientId, id)).orderBy(desc(invoices.createdAt));
  res.json({ data: rows });
});
