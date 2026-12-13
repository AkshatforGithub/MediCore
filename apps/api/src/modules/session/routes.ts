import { Router } from 'express';
import { asc, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { departments, patients, users } from '../../db/schema.js';
import { resolveActor, actorOf } from '../../lib/actor.js';

export const sessionRouter = Router();

/** Accounts shown on the login screen. */
sessionRouter.get('/users', async (_req, res) => {
  const rows = await db.select({ id: users.id, name: users.name, role: users.role, department: departments.name })
    .from(users).leftJoin(departments, eq(departments.id, users.departmentId))
    .where(eq(users.active, true)).orderBy(asc(users.id));
  res.json({ data: rows });
});

sessionRouter.get('/me', resolveActor, async (req, res) => {
  const actor = actorOf(req);
  let mrn: string | null = null;
  if (actor.patientId) {
    const [p] = await db.select({ mrn: patients.mrn }).from(patients).where(eq(patients.id, actor.patientId));
    mrn = p?.mrn ?? null;
  }
  res.json({ data: { ...actor, mrn } });
});
