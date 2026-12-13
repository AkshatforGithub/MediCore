import { waitUntil } from '@vercel/functions';
import type { NextFunction, Request, Response } from 'express';
import { createApp } from './http.js';
import { logger } from './lib/logger.js';
import { processBatch } from './modules/notifications/worker.js';

// Entry point on Vercel. There is no long-running worker there, so the
// notification outbox is drained after every request that changes data.
const app = createApp({
  before: (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET') {
      res.on('finish', () => {
        waitUntil(processBatch().catch((err) => logger.error({ err }, 'notification send failed')));
      });
    }
    next();
  },
});

export default app;
