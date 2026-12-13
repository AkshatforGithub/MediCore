import { and, asc, eq, lt } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { notifications } from '../../db/schema.js';
import { config } from '../../config.js';
import { logger } from '../../lib/logger.js';

export const MAX_ATTEMPTS = 5;

/** Sandbox email/SMS sender: writes to the log instead of a real provider. */
export interface Sender { send(n: typeof notifications.$inferSelect): Promise<void> }
export const sandboxSender: Sender = {
  async send(n) {
    if (process.env.NOTIFY_FAIL === '1') throw new Error('sandbox provider unavailable');
    logger.info({ notificationId: n.id, channel: n.channel, template: n.template }, 'notification sent (sandbox)');
  },
};

/** Sends one batch. Rows are claimed with SKIP LOCKED so two workers never send the same message. */
export async function processBatch(sender: Sender = sandboxSender, batchSize = 20) {
  return db.transaction(async (tx) => {
    const batch = await tx.select().from(notifications)
      .where(and(eq(notifications.status, 'pending'), lt(notifications.attempts, MAX_ATTEMPTS)))
      .orderBy(asc(notifications.id)).limit(batchSize).for('update', { skipLocked: true });
    let sent = 0;
    for (const n of batch) {
      try {
        await sender.send(n);
        await tx.update(notifications).set({ status: 'sent', sentAt: new Date(), attempts: n.attempts + 1, lastError: null })
          .where(eq(notifications.id, n.id));
        sent++;
      } catch (err) {
        const attempts = n.attempts + 1;
        await tx.update(notifications).set({
          attempts, lastError: (err as Error).message.slice(0, 500),
          status: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
        }).where(eq(notifications.id, n.id));
        logger.warn({ notificationId: n.id, attempts }, 'notification send failed');
      }
    }
    return { claimed: batch.length, sent };
  });
}

/** Puts failed notifications back in the queue (admin recovery action). */
export async function retryFailed() {
  const rows = await db.update(notifications).set({ status: 'pending', attempts: 0 })
    .where(eq(notifications.status, 'failed')).returning({ id: notifications.id });
  return rows.length;
}

export function startNotificationWorker() {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await processBatch(); } catch (err) { logger.error({ err }, 'notification worker error'); } finally { running = false; }
  }, config.notifyIntervalMs);
  return () => clearInterval(timer);
}

