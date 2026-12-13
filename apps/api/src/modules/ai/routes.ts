import { Router } from 'express';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { aiFeedback, consents } from '../../db/schema.js';
import { actorOf } from '../../lib/actor.js';
import { assertPatientAccess, requireRole } from '../../lib/access.js';
import { audit } from '../../lib/audit.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { idParam } from '../../lib/ids.js';
import { parse } from '../../lib/validate.js';
import { callAi, relayJson } from './client.js';

export const aiRouter = Router();

async function assertAiConsent(req: Parameters<typeof actorOf>[0], patientId: number) {
  const [c] = await db.select({ status: consents.status }).from(consents)
    .where(and(eq(consents.patientId, patientId), eq(consents.scope, 'ai_processing')));
  if (c?.status !== 'granted') {
    await audit(req, { action: 'ai_access', resourceType: 'patient', resourceId: patientId, patientId, outcome: 'denied', detail: { reason: 'ai_consent_missing' } });
    throw forbidden('This patient has not agreed to AI processing of their records');
  }
}

aiRouter.get('/status', async (req, res) => {
  if (process.env.AI_ENABLED === 'false') return res.json({ data: { enabled: false } });
  try {
    const { res: up } = await callAi(req, '/health', { method: 'GET' });
    res.json({ data: { enabled: up.ok } });
  } catch {
    res.json({ data: { enabled: false } });
  }
});

/** Streams a grounded summary of the patient's record (Server-Sent Events). */
aiRouter.post('/patients/:id/summary', requireRole('doctor', 'nurse'), async (req, res) => {
  const id = idParam(req.params.id);
  await assertPatientAccess(req, id, 'clinical', 'ai_summary');
  await assertAiConsent(req, id);
  const { res: up, done } = await callAi(req, '/assist/summary', { body: { patient_id: id }, stream: true });
  if (!up.ok || !up.body) { done(); return relayJson(res, up); }
  res.status(200);
  res.setHeader('content-type', 'text/event-stream');
  res.setHeader('cache-control', 'no-cache');
  res.setHeader('x-correlation-id', up.headers.get('x-correlation-id') ?? '');
  const stream = Readable.fromWeb(up.body as import('node:stream/web').ReadableStream);
  stream.on('error', () => { done(); res.end(); });
  stream.on('end', done);
  stream.pipe(res);
});

const searchSchema = z.object({ query: z.string().trim().min(2).max(500), patientId: z.number().int().positive().optional() });

aiRouter.post('/search', requireRole('doctor', 'nurse', 'admin'), async (req, res) => {
  const body = parse(searchSchema, req.body);
  if (body.patientId) await assertPatientAccess(req, body.patientId, 'clinical', 'ai_search');
  const { res: up } = await callAi(req, '/retrieval/search', { body: { query: body.query, patient_id: body.patientId ?? null } });
  await relayJson(res, up);
});

aiRouter.post('/patients/:id/reindex', requireRole('doctor', 'admin'), async (req, res) => {
  const id = idParam(req.params.id);
  await assertPatientAccess(req, id, 'clinical', 'ai_reindex');
  await assertAiConsent(req, id);
  const { res: up } = await callAi(req, '/retrieval/ingest', { body: { patient_id: id } });
  await relayJson(res, up);
});

const feedbackSchema = z.object({
  correlationId: z.string().min(8).max(64),
  helpful: z.boolean(),
  comment: z.string().trim().max(1000).optional(),
});

aiRouter.post('/feedback', async (req, res) => {
  const body = parse(feedbackSchema, req.body);
  const [row] = await db.insert(aiFeedback).values({ ...body, actorId: actorOf(req).id }).returning();
  res.status(201).json({ data: row });
});

// Agent: find a follow-up slot and book it after a person approves.
const runSchema = z.object({ patientId: z.number().int().positive(), reason: z.string().trim().max(200).optional() });

aiRouter.post('/agent/runs', requireRole('doctor'), async (req, res) => {
  const body = parse(runSchema, req.body);
  await assertPatientAccess(req, body.patientId, 'clinical', 'agent_start');
  const { res: up } = await callAi(req, '/agent/runs', { body: { patient_id: body.patientId, reason: body.reason ?? 'Follow-up' } });
  await relayJson(res, up);
});

aiRouter.get('/agent/runs/:id', requireRole('doctor', 'admin'), async (req, res) => {
  const id = idParam(req.params.id);
  const { res: up } = await callAi(req, `/agent/runs/${id}`, { method: 'GET' });
  await relayJson(res, up);
});

const decisionSchema = z.object({ decision: z.enum(['approve', 'reject']) });

aiRouter.post('/agent/runs/:id/decision', requireRole('doctor'), async (req, res) => {
  const id = idParam(req.params.id);
  const { decision } = parse(decisionSchema, req.body);
  const { res: up } = await callAi(req, `/agent/runs/${id}/decision`, { body: { decision } });
  await audit(req, { action: `agent_${decision}`, resourceType: 'agent_run', resourceId: id, outcome: 'allowed' });
  await relayJson(res, up);
});

// Operational analytics from the Python service (works even when AI features are off).
const REPORTS = new Set(['utilization', 'wait-times', 'lab-turnaround', 'population']);
const rangeSchema = z.object({ start: z.iso.date().optional(), end: z.iso.date().optional() });

aiRouter.get('/analytics/:report', requireRole('admin', 'doctor'), async (req, res) => {
  const report = String(req.params.report);
  if (!REPORTS.has(report)) throw notFound('Report');
  const q = parse(rangeSchema, req.query);
  const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString();
  const { res: up } = await callAi(req, `/analytics/${report}${qs ? `?${qs}` : ''}`, { method: 'GET', aiFeature: false });
  await relayJson(res, up);
});
