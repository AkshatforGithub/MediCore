import 'dotenv/config';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: process.env.NODE_ENV === 'test'
    ? required('TEST_DATABASE_URL')
    : required('DATABASE_URL'),
  aiServiceUrl: process.env.AI_SERVICE_URL ?? 'http://localhost:8001',
  aiTimeoutMs: Number(process.env.AI_TIMEOUT_MS ?? 15000),
  dbConnectTimeoutMs: Number(process.env.DB_CONNECT_TIMEOUT_MS ?? 5000),
  notifyIntervalMs: Number(process.env.NOTIFY_INTERVAL_MS ?? 5000),
  logLevel: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
};
