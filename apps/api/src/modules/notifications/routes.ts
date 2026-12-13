import { Router } from 'express';
import { desc, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { notifications } from '../../db/schema.js';
import { requireRole } from '../../lib/access.js';
import { audit } from '../../lib/audit.js';
import { retryFailed } from './worker.js';

export const notificationsRouter = Router();

notificationsRouter.get('/', requireRole('admin'), async (_req, res) => {
  const [rows, [summary]] = await Promise.all([
    db.select({ id: notifications.id, channel: notifications.channel, template: notifications.template, status: notifications.status,
      attempts: notifications.attempts, lastError: notifications.lastError, createdAt: notifications.createdAt, sentAt: notifications.sentAt })
      .from(notifications).orderBy(desc(notifications.id)).limit(100),
    db.select({
      pending: sql<number>`count(*) filter (where status = 'pending')::int`,
      sent: sql<number>`count(*) filter (where status = 'sent')::int`,
      failed: sql<number>`count(*) filter (where status = 'failed')::int`,
    }).from(notifications),
  ]);
  res.json({ data: rows, meta: summary });
});

notificationsRouter.post('/retry-failed', requireRole('admin'), async (req, res) => {
  const requeued = await retryFailed();
  await audit(req, { action: 'retry_failed_notifications', resourceType: 'notification', outcome: 'allowed', detail: { requeued } });
  res.json({ data: { requeued } });
});
