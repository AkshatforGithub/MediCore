import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { config } from '../config.js';
import { logger } from '../lib/logger.js';
import * as schema from './schema.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10, connectionTimeoutMillis: config.dbConnectTimeoutMs });
// A dropped idle connection is logged; the next query opens a fresh one.
pool.on('error', (err) => logger.error({ err: err.message }, 'database connection lost'));
export const db = drizzle(pool, { schema });
export type DB = typeof db;
export type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];
export type Executor = DB | Tx;
