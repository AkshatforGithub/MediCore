import type { Executor } from '../../db/client.js';
import { notifications } from '../../db/schema.js';

export interface OutboxMessage {
  channel: 'email' | 'sms';
  recipient: string | null | undefined;
  template: string;
  payload: Record<string, unknown>;
  /** Same key = same message; a retried request never queues it twice. */
  dedupeKey: string;
}

/** Queue a notification in the caller's transaction so it is only sent if the change commits. */
export async function enqueue(exec: Executor, msg: OutboxMessage) {
  if (!msg.recipient) return;
  await exec.insert(notifications).values({
    channel: msg.channel, recipient: msg.recipient, template: msg.template, payload: msg.payload, dedupeKey: msg.dedupeKey,
  }).onConflictDoNothing({ target: notifications.dedupeKey });
}
