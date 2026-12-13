import { createApp } from './http.js';
import { config } from './config.js';
import { pool } from './db/client.js';
import { logger } from './lib/logger.js';
import { startNotificationWorker } from './modules/notifications/worker.js';

const app = createApp();
const server = app.listen(config.port, () => logger.info({ port: config.port }, 'api listening'));
const stopWorker = startNotificationWorker();

function shutdown(signal: string) {
  logger.info({ signal }, 'shutting down');
  stopWorker();
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
