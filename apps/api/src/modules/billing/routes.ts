import { Router } from 'express';
import { z } from 'zod';
import { asc, desc, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { invoiceItems, invoices, patients, payments } from '../../db/schema.js';
import { actorOf } from '../../lib/actor.js';
import { assertPatientAccess, requireRole } from '../../lib/access.js';
import { audit } from '../../lib/audit.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { idParam } from '../../lib/ids.js';
import { parse } from '../../lib/validate.js';
import { recordPayment } from './service.js';

export const billingRouter = Router();

billingRouter.get('/invoices', requireRole('billing', 'admin', 'patient'), async (req, res) => {
  const actor = actorOf(req);
  const rows = await db.select({
    id: invoices.id, patientId: invoices.patientId, patient: patients.name, mrn: patients.mrn, status: invoices.status,
    totalCents: invoices.totalCents, paidCents: invoices.paidCents, createdAt: invoices.createdAt,
  }).from(invoices).innerJoin(patients, eq(patients.id, invoices.patientId))
    .where(actor.role === 'patient' ? eq(invoices.patientId, actor.patientId ?? -1) : undefined)
    .orderBy(desc(invoices.createdAt)).limit(200);
  res.json({ data: rows });
});

billingRouter.get('/invoices/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const [inv] = await db.select().from(invoices).where(eq(invoices.id, id));
  if (!inv) throw notFound('Invoice');
  await assertPatientAccess(req, inv.patientId, 'billing', 'view_invoice', { resourceType: 'invoice', resourceId: id });
  const [[p], items, pays] = await Promise.all([
    db.select({ name: patients.name, mrn: patients.mrn }).from(patients).where(eq(patients.id, inv.patientId)),
    db.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, id)).orderBy(asc(invoiceItems.id)),
    db.select().from(payments).where(eq(payments.invoiceId, id)).orderBy(asc(payments.createdAt)),
  ]);
  res.json({ data: { ...inv, patient: p, items, payments: pays } });
});

const createSchema = z.object({
  patientId: z.number().int().positive(),
  encounterId: z.number().int().positive().optional(),
  items: z.array(z.object({
    description: z.string().trim().min(2).max(200),
    amountCents: z.number().int().positive().max(100_000_000),
  })).min(1).max(50),
});

billingRouter.post('/invoices', requireRole('billing', 'admin'), async (req, res) => {
  const body = parse(createSchema, req.body);
  await assertPatientAccess(req, body.patientId, 'billing', 'create_invoice');
  const total = body.items.reduce((s, i) => s + i.amountCents, 0);
  const inv = await db.transaction(async (tx) => {
    const [row] = await tx.insert(invoices).values({ patientId: body.patientId, encounterId: body.encounterId, totalCents: total }).returning();
    await tx.insert(invoiceItems).values(body.items.map((i) => ({ ...i, invoiceId: row.id })));
    return row;
  });
  res.status(201).json({ data: inv });
});

const paySchema = z.object({
  amountCents: z.number().int().positive(),
  method: z.enum(['card', 'cash', 'upi']),
});

billingRouter.post('/invoices/:id/payments', requireRole('billing'), async (req, res) => {
  const id = idParam(req.params.id);
  const body = parse(paySchema, req.body);
  const key = req.header('idempotency-key');
  if (!key || !/^[\w-]{8,100}$/.test(key)) throw badRequest('An Idempotency-Key header (8-100 letters, digits, - or _) is required');
  const [inv] = await db.select({ patientId: invoices.patientId }).from(invoices).where(eq(invoices.id, id));
  if (!inv) throw notFound('Invoice');
  await assertPatientAccess(req, inv.patientId, 'billing', 'record_payment', { resourceType: 'invoice', resourceId: id, auditAllowed: false });

  const result = await recordPayment(db, { invoiceId: id, ...body, idempotencyKey: key, recordedBy: actorOf(req).id });
  if (!result.replayed) {
    await audit(req, { action: 'record_payment', resourceType: 'invoice', resourceId: id, patientId: inv.patientId, outcome: 'allowed', detail: { amountCents: body.amountCents } });
  }
  res.status(result.replayed ? 200 : 201).json({ data: result, meta: { replayed: result.replayed } });
});
