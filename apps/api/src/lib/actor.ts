import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { patients, users } from '../db/schema.js';
import { unauthorized } from './errors.js';

export type Role = 'patient' | 'receptionist' | 'doctor' | 'nurse' | 'lab_tech' | 'billing' | 'admin';

export interface Actor {
  id: number;
  name: string;
  role: Role;
  /** Set when the actor is a patient: their own patient record id. */
  patientId: number | null;
}

declare global {
  namespace Express {
    interface Request {
      actor?: Actor;
    }
  }
}

/** Resolves the signed-in user from the X-User-Id header chosen on the login screen. */
export async function resolveActor(req: Request, _res: Response, next: NextFunction) {
  const raw = req.header('x-user-id');
  const id = Number(raw);
  if (!raw || !Number.isInteger(id) || id <= 0) return next(unauthorized());

  const [row] = await db
    .select({ id: users.id, name: users.name, role: users.role, active: users.active, patientId: patients.id })
    .from(users)
    .leftJoin(patients, eq(patients.userId, users.id))
    .where(eq(users.id, id));
  if (!row || !row.active) return next(unauthorized('Unknown user'));

  req.actor = { id: row.id, name: row.name, role: row.role, patientId: row.patientId ?? null };
  next();
}

export function actorOf(req: Request): Actor {
  if (!req.actor) throw unauthorized();
  return req.actor;
}
