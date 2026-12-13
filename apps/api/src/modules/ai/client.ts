import type { Request } from 'express';
import { config } from '../../config.js';
import { actorOf } from '../../lib/actor.js';
import { clinicallyAccessiblePatientIds } from '../../lib/access.js';
import { AppError } from '../../lib/errors.js';

export const aiUnavailable = () => new AppError(503, 'AI_UNAVAILABLE', 'The assistant is unavailable right now. Everything else keeps working.');

/** Calls the AI service with the caller's identity and the patients they may see. */
export async function callAi(req: Request, path: string, init: { method?: string; body?: unknown; stream?: boolean; aiFeature?: boolean } = {}) {
  if (init.aiFeature !== false && process.env.AI_ENABLED === 'false') throw aiUnavailable();
  const actor = actorOf(req);
  const allowed = await clinicallyAccessiblePatientIds(actor);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), config.aiTimeoutMs);
  req.on('close', () => ctrl.abort());
  try {
    const res = await fetch(`${config.aiServiceUrl}${path}`, {
      method: init.method ?? 'POST',
      signal: ctrl.signal,
      headers: {
        'content-type': 'application/json',
        'x-request-id': String(req.id),
        'x-actor-id': String(actor.id),
        'x-actor-role': actor.role,
        'x-allowed-patients': allowed === 'all' ? 'all' : allowed.join(','),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    if (!init.stream) clearTimeout(timer);
    return { res, done: () => clearTimeout(timer) };
  } catch {
    clearTimeout(timer);
    throw aiUnavailable();
  }
}

/** Relays the AI service's JSON answer, keeping its status and error body. */
export async function relayJson(res: import('express').Response, upstream: Response) {
  const text = await upstream.text();
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw aiUnavailable(); }
  if (upstream.status >= 500) throw aiUnavailable();
  res.status(upstream.status).json(body);
}
