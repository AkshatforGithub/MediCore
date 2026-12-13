import { Router } from 'express';
import { z } from 'zod';
import { and, count, desc, eq, type SQL } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { auditLogs, users } from '../../db/schema.js';
import { requireRole } from '../../lib/access.js';
import { pageParams, paged } from '../../lib/pagination.js';
import { parse } from '../../lib/validate.js';

export const auditRouter = Router();

const query = z.object({
  outcome: z.enum(['allowed', 'denied']).optional(),
  patientId: z.coerce.number().int().positive().optional(),
  actorId: z.coerce.number().int().positive().optional(),
});

auditRouter.get('/', requireRole('admin'), async (req, res) => {
  const q = parse(query, req.query);
  const { page, pageSize, limit, offset } = pageParams(req.query);
  const f: SQL[] = [];
  if (q.outcome) f.push(eq(auditLogs.outcome, q.outcome));
  if (q.patientId) f.push(eq(auditLogs.patientId, q.patientId));
  if (q.actorId) f.push(eq(auditLogs.actorId, q.actorId));
  const where = f.length ? and(...f) : undefined;
  const [rows, [{ total }]] = await Promise.all([
    db.select({
      id: auditLogs.id, at: auditLogs.at, actorId: auditLogs.actorId, actor: users.name, actorRole: auditLogs.actorRole,
      action: auditLogs.action, resourceType: auditLogs.resourceType, resourceId: auditLogs.resourceId,
      patientId: auditLogs.patientId, outcome: auditLogs.outcome, requestId: auditLogs.requestId, detail: auditLogs.detail,
    }).from(auditLogs).leftJoin(users, eq(users.id, auditLogs.actorId))
      .where(where).orderBy(desc(auditLogs.at), desc(auditLogs.id)).limit(limit).offset(offset),
    db.select({ total: count() }).from(auditLogs).where(where),
  ]);
  res.json(paged(rows, total, page, pageSize));
});
