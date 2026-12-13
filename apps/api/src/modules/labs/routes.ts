import { Router } from 'express';
import { z } from 'zod';
import { and, asc, eq, inArray, type SQL } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { labOrders, labResults, patients } from '../../db/schema.js';
import { actorOf } from '../../lib/actor.js';
import { assertPatientAccess, requireRole } from '../../lib/access.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { idParam } from '../../lib/ids.js';
import { assertTransition, type TransitionMap } from '../../lib/transitions.js';
import { parse } from '../../lib/validate.js';
import { enqueue } from '../notifications/outbox.js';
import { flagFor, LAB_TESTS } from './catalog.js';

export const labsRouter = Router();

type LabStatus = 'ordered' | 'collected' | 'resulted' | 'cancelled';
export const LAB_FLOW: TransitionMap<LabStatus> = {
  ordered: ['collected', 'cancelled'], collected: ['resulted', 'cancelled'], resulted: [], cancelled: [],
};

labsRouter.get('/lab-tests', (_req, res) => { res.json({ data: Object.values(LAB_TESTS) }); });

const worklistQuery = z.object({
  status: z.enum(['ordered', 'collected', 'resulted', 'cancelled']).optional(),
});

labsRouter.get('/lab-orders', requireRole('lab_tech', 'doctor', 'admin'), async (req, res) => {
  const actor = actorOf(req);
  const { status } = parse(worklistQuery, req.query);
  const filters: SQL[] = [];
  if (status) filters.push(eq(labOrders.status, status));
  else filters.push(inArray(labOrders.status, ['ordered', 'collected']));
  if (actor.role === 'doctor') filters.push(eq(labOrders.orderedBy, actor.id));
  const rows = await db.select({
    id: labOrders.id, patientId: labOrders.patientId, patient: patients.name, mrn: patients.mrn, testCode: labOrders.testCode,
    status: labOrders.status, orderedAt: labOrders.orderedAt, collectedAt: labOrders.collectedAt, resultedAt: labOrders.resultedAt,
  }).from(labOrders).innerJoin(patients, eq(patients.id, labOrders.patientId))
    .where(and(...filters)).orderBy(asc(labOrders.orderedAt)).limit(200);
  res.json({ data: rows.map((r) => ({ ...r, test: LAB_TESTS[r.testCode] ?? null })) });
});

async function loadOrder(id: number) {
  const [o] = await db.select().from(labOrders).where(eq(labOrders.id, id));
  if (!o) throw notFound('Lab order');
  return o;
}

labsRouter.post('/lab-orders/:id/collect', requireRole('lab_tech', 'nurse'), async (req, res) => {
  const id = idParam(req.params.id);
  const o = await loadOrder(id);
  await assertPatientAccess(req, o.patientId, req.actor!.role === 'nurse' ? 'clinical' : 'lab', 'collect_sample', { resourceType: 'lab_order', resourceId: id });
  assertTransition(LAB_FLOW, o.status, 'collected', 'lab order');
  const [row] = await db.update(labOrders).set({ status: 'collected', collectedAt: new Date() })
    .where(and(eq(labOrders.id, id), eq(labOrders.status, o.status))).returning();
  if (!row) throw conflict('STALE_STATE', 'Lab order was changed by someone else, reload and try again');
  res.json({ data: row });
});

const resultSchema = z.object({
  value: z.number().finite(),
  unit: z.string().trim().min(1).max(20),
  note: z.string().trim().max(1000).optional(),
});

labsRouter.post('/lab-orders/:id/result', requireRole('lab_tech'), async (req, res) => {
  const id = idParam(req.params.id);
  const body = parse(resultSchema, req.body);
  const o = await loadOrder(id);
  await assertPatientAccess(req, o.patientId, 'lab', 'enter_lab_result', { resourceType: 'lab_order', resourceId: id });
  assertTransition(LAB_FLOW, o.status, 'resulted', 'lab order');

  const test = LAB_TESTS[o.testCode];
  if (!test.units.includes(body.unit)) {
    throw badRequest(`Unit "${body.unit}" is not valid for ${test.name}. Use ${test.units.join(' or ')}.`, [{ path: 'unit', message: 'invalid unit' }]);
  }
  if (body.value < test.min || body.value > test.max) {
    throw badRequest(`Value ${body.value} is outside the plausible range for ${test.name} (${test.min}-${test.max} ${body.unit})`, [{ path: 'value', message: 'implausible value' }]);
  }

  const flag = flagFor(test, body.value);
  const result = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(labOrders).where(eq(labOrders.id, id)).for('update');
    assertTransition(LAB_FLOW, locked.status, 'resulted', 'lab order');
    const [r] = await tx.insert(labResults).values({
      labOrderId: id, value: String(body.value), unit: body.unit, refLow: String(test.refLow), refHigh: String(test.refHigh),
      flag, note: body.note, enteredBy: actorOf(req).id,
    }).returning();
    await tx.update(labOrders).set({ status: 'resulted', resultedAt: new Date() }).where(eq(labOrders.id, id));
    const [p] = await tx.select({ email: patients.email, name: patients.name }).from(patients).where(eq(patients.id, o.patientId));
    await enqueue(tx, { channel: 'email', recipient: p.email, template: 'lab_result_ready', payload: { patient: p.name, test: test.name }, dedupeKey: `lab-${id}-ready-email` });
    await audit(req, { action: 'enter_lab_result', resourceType: 'lab_order', resourceId: id, patientId: o.patientId, outcome: 'allowed', detail: { flag } }, tx);
    return r;
  });
  res.status(201).json({ data: result });
});
