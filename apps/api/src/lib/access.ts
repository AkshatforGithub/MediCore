import type { NextFunction, Request, Response } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { db, type Executor } from '../db/client.js';
import { appointments, careTeam, consents, encounters, patients } from '../db/schema.js';
import { actorOf, type Actor, type Role } from './actor.js';
import { audit } from './audit.js';
import { forbidden, notFound } from './errors.js';

/**
 * What the caller wants to do with a patient's data.
 * - demographics: name, MRN, contact details, appointments
 * - clinical:     encounters, diagnoses, prescriptions, lab results, AI summaries
 * - lab:          lab orders and results entry (lab staff)
 * - billing:      invoices and payments
 */
export type Purpose = 'demographics' | 'clinical' | 'lab' | 'billing';

const ROLE_PURPOSES: Record<Role, Purpose[]> = {
  patient: ['demographics', 'clinical', 'billing'],
  receptionist: ['demographics'],
  doctor: ['demographics', 'clinical', 'lab'],
  nurse: ['demographics', 'clinical'],
  lab_tech: ['demographics', 'lab'],
  billing: ['demographics', 'billing'],
  admin: ['demographics', 'clinical', 'lab', 'billing'],
};

export interface AccessDecision { allowed: boolean; reason: string }

async function hasTreatmentConsent(exec: Executor, patientId: number) {
  const [c] = await exec.select({ status: consents.status }).from(consents)
    .where(and(eq(consents.patientId, patientId), eq(consents.scope, 'treatment')));
  return c?.status === 'granted';
}

async function hasCareRelationship(exec: Executor, actor: Actor, patientId: number) {
  if (actor.role === 'doctor') {
    const [p] = await exec.select({ id: patients.id }).from(patients)
      .where(and(eq(patients.id, patientId), eq(patients.primaryDoctorId, actor.id)));
    if (p) return true;
    const [a] = await exec.select({ id: appointments.id }).from(appointments)
      .where(and(eq(appointments.patientId, patientId), eq(appointments.doctorId, actor.id))).limit(1);
    if (a) return true;
    const [e] = await exec.select({ id: encounters.id }).from(encounters)
      .where(and(eq(encounters.patientId, patientId), eq(encounters.doctorId, actor.id))).limit(1);
    return !!e;
  }
  if (actor.role === 'nurse') {
    const [m] = await exec.select({ p: careTeam.patientId }).from(careTeam)
      .where(and(eq(careTeam.patientId, patientId), eq(careTeam.userId, actor.id)));
    return !!m;
  }
  return false;
}

export async function decidePatientAccess(
  actor: Actor, patientId: number, purpose: Purpose, exec: Executor = db,
): Promise<AccessDecision> {
  if (!ROLE_PURPOSES[actor.role].includes(purpose)) return { allowed: false, reason: 'role' };
  if (actor.role === 'patient') {
    return actor.patientId === patientId ? { allowed: true, reason: 'self' } : { allowed: false, reason: 'not_own_record' };
  }
  if (actor.role === 'admin') return { allowed: true, reason: 'admin' };
  if (purpose === 'clinical') {
    if (!(await hasCareRelationship(exec, actor, patientId))) return { allowed: false, reason: 'no_care_relationship' };
    if (!(await hasTreatmentConsent(exec, patientId))) return { allowed: false, reason: 'consent_revoked' };
  }
  return { allowed: true, reason: 'role' };
}

/** Throws 404/403 and writes an audit row either way for clinical reads and every denial. */
export async function assertPatientAccess(
  req: Request, patientId: number, purpose: Purpose, action: string,
  opts: { resourceType?: string; resourceId?: string | number; auditAllowed?: boolean } = {},
) {
  const actor = actorOf(req);
  const [exists] = await db.select({ id: patients.id }).from(patients).where(eq(patients.id, patientId));
  const decision = exists
    ? await decidePatientAccess(actor, patientId, purpose)
    : { allowed: false, reason: 'not_found' };

  const auditAllowed = opts.auditAllowed ?? purpose !== 'demographics';
  if (!decision.allowed || auditAllowed) {
    await audit(req, {
      action, resourceType: opts.resourceType ?? 'patient', resourceId: opts.resourceId ?? patientId,
      patientId: exists ? patientId : null,
      outcome: decision.allowed ? 'allowed' : 'denied',
      detail: { purpose, reason: decision.reason },
    });
  }
  if (!exists) throw notFound('Patient');
  if (!decision.allowed) {
    throw forbidden(decision.reason === 'consent_revoked'
      ? 'Patient has revoked consent for access to treatment records'
      : 'You do not have access to this record');
  }
}

/** Role gate for a whole route. Denials are audited. */
export function requireRole(...roles: Role[]) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const actor = actorOf(req);
    if (roles.includes(actor.role)) return next();
    await audit(req, {
      action: `${req.method} ${req.baseUrl}${req.route?.path ?? ''}`,
      resourceType: 'route', outcome: 'denied', detail: { reason: 'role', required: roles },
    });
    next(forbidden('Your role cannot perform this action'));
  };
}

/** Patient ids the actor may read clinically: used for list filtering and AI retrieval scope. */
export async function clinicallyAccessiblePatientIds(actor: Actor, exec: Executor = db): Promise<number[] | 'all'> {
  if (actor.role === 'admin') return 'all';
  if (actor.role === 'patient') return actor.patientId ? [actor.patientId] : [];
  if (actor.role !== 'doctor' && actor.role !== 'nurse') return [];
  const rel = actor.role === 'doctor'
    ? sql`(${patients.primaryDoctorId} = ${actor.id}
          OR EXISTS (SELECT 1 FROM ${appointments} a WHERE a.patient_id = ${patients.id} AND a.doctor_id = ${actor.id})
          OR EXISTS (SELECT 1 FROM ${encounters} e WHERE e.patient_id = ${patients.id} AND e.doctor_id = ${actor.id}))`
    : sql`EXISTS (SELECT 1 FROM ${careTeam} ct WHERE ct.patient_id = ${patients.id} AND ct.user_id = ${actor.id})`;
  const rows = await exec.select({ id: patients.id }).from(patients)
    .where(and(rel, sql`EXISTS (SELECT 1 FROM ${consents} c WHERE c.patient_id = ${patients.id} AND c.scope = 'treatment' AND c.status = 'granted')`));
  return rows.map((r) => r.id);
}

