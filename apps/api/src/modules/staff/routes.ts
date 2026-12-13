import { Router } from 'express';
import { z } from 'zod';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { departments, users } from '../../db/schema.js';
import { idParam } from '../../lib/ids.js';
import { parse } from '../../lib/validate.js';
import { availableSlots } from '../appointments/service.js';

export const staffRouter = Router();

staffRouter.get('/departments', async (_req, res) => {
  res.json({ data: await db.select().from(departments).orderBy(asc(departments.name)) });
});

const staffQuery = z.object({
  role: z.enum(['receptionist', 'doctor', 'nurse', 'lab_tech', 'billing', 'admin']).optional(),
});

staffRouter.get('/staff', async (req, res) => {
  const { role } = parse(staffQuery, req.query);
  const rows = await db.select({ id: users.id, name: users.name, role: users.role, department: departments.name })
    .from(users).leftJoin(departments, eq(departments.id, users.departmentId))
    .where(role ? and(eq(users.role, role), eq(users.active, true)) : eq(users.active, true))
    .orderBy(asc(users.name));
  res.json({ data: rows.filter((r) => r.role !== 'patient') });
});

const slotQuery = z.object({ date: z.iso.date() });

staffRouter.get('/doctors/:id/slots', async (req, res) => {
  const doctorId = idParam(req.params.id);
  const { date } = parse(slotQuery, req.query);
  res.json({ data: await availableSlots(db, doctorId, date) });
});
