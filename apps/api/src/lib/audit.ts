import type { Request } from 'express';
import { db, type Executor } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { logger } from './logger.js';

export interface AuditEntry {
  action: string;
  resourceType: string;
  resourceId?: string | number | null;
  patientId?: number | null;
  outcome: 'allowed' | 'denied';
  detail?: Record<string, unknown>;
}

export async function audit(req: Request, entry: AuditEntry, exec: Executor = db) {
  const row = {
    actorId: req.actor?.id ?? null,
    actorRole: req.actor?.role ?? null,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId == null ? null : String(entry.resourceId),
    patientId: entry.patientId ?? null,
    outcome: entry.outcome,
    requestId: String(req.id),
    detail: entry.detail ?? null,
  };
  await exec.insert(auditLogs).values(row);
  if (entry.outcome === 'denied') {
    logger.warn({ requestId: String(req.id), actorId: row.actorId, action: row.action, resource: row.resourceType, resourceId: row.resourceId }, 'access denied');
  }
}
