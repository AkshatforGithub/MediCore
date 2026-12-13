import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import { sql } from 'drizzle-orm';
import { db } from './db/client.js';
import { logger } from './lib/logger.js';
import { AppError } from './lib/errors.js';
import { resolveActor } from './lib/actor.js';
import { sessionRouter } from './modules/session/routes.js';
import { patientsRouter } from './modules/patients/routes.js';
import { staffRouter } from './modules/staff/routes.js';
import { consentsRouter } from './modules/consents/routes.js';
import { appointmentsRouter } from './modules/appointments/routes.js';
import { encountersRouter } from './modules/encounters/routes.js';
import { labsRouter } from './modules/labs/routes.js';
import { billingRouter } from './modules/billing/routes.js';
import { auditRouter } from './modules/audit/routes.js';
import { fhirRouter } from './modules/fhir/routes.js';
import { notificationsRouter } from './modules/notifications/routes.js';
import { aiRouter } from './modules/ai/routes.js';

// Driver and Postgres codes that mean the database cannot be reached.
const DB_DOWN_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNRESET', '57P01', '57P03', '08001', '08006']);

// The spec sits next to package.json; the lookup also covers bundled deployments.
function specPath() {
  const candidates = [
    fileURLToPath(new URL('../openapi.yaml', import.meta.url)),
    fileURLToPath(new URL('./openapi.yaml', import.meta.url)),
    join(process.cwd(), 'openapi.yaml'),
    join(process.cwd(), 'apps/api/openapi.yaml'),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

export function createApp(opts: { before?: RequestHandler } = {}) {
  const app = express();
  if (opts.before) app.use(opts.before);
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    const incoming = req.header('x-request-id');
    req.id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    res.setHeader('x-request-id', req.id);
    next();
  });
  app.use(pinoHttp({ logger, genReqId: (req) => String((req as Request).id), autoLogging: { ignore: (req) => req.url === '/health' } }));
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', process.env.WEB_ORIGIN ?? 'http://localhost:3000');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-User-Id, Idempotency-Key, X-Request-Id');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '200kb' }));

  app.get('/health', (_req, res) => { res.json({ status: 'ok' }); });
  app.get('/ready', async (_req, res) => {
    try {
      await db.execute(sql`select 1`);
      res.json({ status: 'ready', database: 'up' });
    } catch {
      res.status(503).json({ status: 'not_ready', database: 'down' });
    }
  });

  const spec = YAML.parse(readFileSync(specPath(), 'utf8'));
  app.get('/openapi.json', (_req, res) => { res.json(spec); });
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(spec));

  app.use('/v1/session', sessionRouter);

  const v1 = express.Router();
  v1.use(resolveActor);
  v1.use('/patients', patientsRouter);
  v1.use('/patients', consentsRouter);
  v1.use('/', staffRouter);
  v1.use('/', appointmentsRouter);
  v1.use('/', encountersRouter);
  v1.use('/', labsRouter);
  v1.use('/', billingRouter);
  v1.use('/audit-logs', auditRouter);
  v1.use('/fhir', fhirRouter);
  v1.use('/notifications', notificationsRouter);
  v1.use('/ai', aiRouter);
  app.use('/v1', v1);

  app.use((req, _res, next) => next(new AppError(404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`)));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details, requestId: req.id } });
    }
    if (err && typeof err === 'object' && 'type' in err && (err as { type: string }).type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'MALFORMED_JSON', message: 'Request body is not valid JSON', requestId: req.id } });
    }
    const pgCode = (err as { code?: string; cause?: { code?: string } })?.cause?.code ?? (err as { code?: string })?.code;
    if (pgCode === '23505' || pgCode === '23P01') {
      return res.status(409).json({ error: { code: 'CONFLICT', message: 'This change conflicts with an existing record', requestId: req.id } });
    }
    req.log.error({ err }, 'unhandled error');
    const cause = (err as { cause?: { message?: string } })?.cause ?? err;
    const dbDown = DB_DOWN_CODES.has(String(pgCode)) || /Connection terminated|timeout exceeded when trying to connect/i.test(String((cause as { message?: string })?.message));
    res.status(dbDown ? 503 : 500).json({
      error: dbDown
        ? { code: 'SERVICE_UNAVAILABLE', message: 'Database is unavailable, try again shortly', requestId: req.id }
        : { code: 'INTERNAL_ERROR', message: 'Something went wrong', requestId: req.id },
    });
  });

  return app;
}
