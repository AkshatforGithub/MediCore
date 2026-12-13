import { Router } from 'express';
import { z } from 'zod';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { consents, documentChunks } from '../../db/schema.js';
import { actorOf } from '../../lib/actor.js';
import { assertPatientAccess } from '../../lib/access.js';
import { audit } from '../../lib/audit.js';
import { forbidden } from '../../lib/errors.js';
import { idParam } from '../../lib/ids.js';
import { parse } from '../../lib/validate.js';

export const consentsRouter = Router();

consentsRouter.get('/:id/consents', async (req, res) => {
  const id = idParam(req.params.id);
  await assertPatientAccess(req, id, 'demographics', 'view_consents', { auditAllowed: false });
  res.json({ data: await db.select().from(consents).where(eq(consents.patientId, id)) });
});

const scopeSchema = z.enum(['treatment', 'data_sharing', 'ai_processing']);
const bodySchema = z.object({ status: z.enum(['granted', 'revoked']) });

/** Patients change their own consent; reception and admin record it on their behalf. */
consentsRouter.put('/:id/consents/:scope', async (req, res) => {
  const actor = actorOf(req);
  const id = idParam(req.params.id);
  const scope = parse(scopeSchema, req.params.scope);
  const { status } = parse(bodySchema, req.body);

  const mayChange = (actor.role === 'patient' && actor.patientId === id) || actor.role === 'receptionist' || actor.role === 'admin';
  if (!mayChange) {
    await audit(req, { action: 'change_consent', resourceType: 'consent', resourceId: scope, patientId: id, outcome: 'denied', detail: { reason: 'role' } });
    throw forbidden('Only the patient, reception or an administrator can change consent');
  }
  await assertPatientAccess(req, id, 'demographics', 'change_consent', { auditAllowed: false });

  const row = await db.transaction(async (tx) => {
    const [c] = await tx.insert(consents).values({ patientId: id, scope, status, updatedBy: actor.id })
      .onConflictDoUpdate({ target: [consents.patientId, consents.scope], set: { status, updatedBy: actor.id, updatedAt: new Date() } })
      .returning();
    if (scope === 'ai_processing' && status === 'revoked') {
      // Revoked AI consent removes the patient's indexed text from retrieval straight away.
      await tx.update(documentChunks).set({ deletedAt: new Date() })
        .where(and(eq(documentChunks.patientId, id), isNull(documentChunks.deletedAt)));
    }
    await audit(req, { action: 'change_consent', resourceType: 'consent', resourceId: scope, patientId: id, outcome: 'allowed', detail: { status } }, tx);
    return c;
  });
  res.json({ data: row });
});
