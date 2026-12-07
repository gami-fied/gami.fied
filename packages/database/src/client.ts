import { createLogger } from '@gami/config';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema/index.js';

const noticeLog = createLogger('database');

const isTestEnv = process.env['NODE_ENV'] === 'test' || process.env['VITEST'] === 'true';

const defaultTestUrl = 'postgresql://gami:gami_dev_password@localhost:5432/gami_community_test';
const defaultDevUrl = 'postgresql://gami:gami_dev_password@localhost:5432/gami_community';

const connectionString = isTestEnv
  ? process.env['DATABASE_URL_TEST'] || defaultTestUrl
  : process.env['DATABASE_URL'] || defaultDevUrl;

const statementTimeoutMs = Number(process.env['DATABASE_STATEMENT_TIMEOUT_MS']) || (isTestEnv ? 0 : 30_000);

export const queryClient = postgres(connectionString, {
  // Raise this for a worker with high concurrency, and keep it under what PostgreSQL allows.
  max: Number(process.env['DATABASE_POOL_MAX']) || (isTestEnv ? 5 : 10),
  idle_timeout: 20,
  connect_timeout: 10,
  ...(statementTimeoutMs > 0 ? { connection: { statement_timeout: statementTimeoutMs } } : {}),
  // PostgreSQL notices, such as "column already exists, skipping" from migrations, are not
  // problems. postgres.js prints each as a raw object by default, which looks like an error on a
  // first install, so they go to the debug log instead.
  onnotice: (notice) => noticeLog.debug(notice.message ?? 'PostgreSQL notice', { code: notice.code }),
});

export const db = drizzle(queryClient, { schema });

export async function closeDatabaseConnection(): Promise<void> {
  await queryClient.end();
}
