import { unlinkSync, writeFileSync } from 'node:fs';
import { validateProductionConfig, createLogger } from '@gami/config';
import {
  getQueueConfig,
  getRedisConnection,
  recordWorkerActivity,
  startWorkerHeartbeat,
  stopWorkerHeartbeat,
  waitForRedis,
} from '@gami/queue';
import { Worker } from 'bullmq';
import { registerPushProviders } from '@gami/integrations';
import { startLifecycle, stopLifecycle } from './lifecycle.js';
import { startMaintenance, stopMaintenance } from './maintenance.js';
import { startDemoCleanup, stopDemoCleanup } from './demo-cleanup.js';
import { startOutboxPoller, stopOutboxPoller } from './outbox-poller.js';
import { processEventJob } from './processor.js';
import { listPlugins } from '@gami/rules';
import { loadPlugins } from '@gami/rules/node';

const log = createLogger('Worker');

validateProductionConfig(process.env, { service: 'worker' });

// Plugins add rule actions. A plugin that cannot load stops start-up, so rules never fail quietly.
await loadPlugins();
if (listPlugins().plugins.length > 0) log.info('Loaded plugins', { plugins: listPlugins().plugins.map((plugin) => plugin.name) });

const cfg = getQueueConfig();
const connection = getRedisConnection();

registerPushProviders();
// The heartbeat, outbox poller and retention pass use Redis straight away. Wait for Redis first
// so the initial poll and retention pass do not fail during startup.
await waitForRedis();
startOutboxPoller();
startWorkerHeartbeat();
startMaintenance();
// Only on a demo instance: deletes live demos once they expire.
if (startDemoCleanup()) log.info('Demo cleanup is on');
startLifecycle();

/** Jobs processed at once. Each holds a database connection while it works. */
const concurrency = Math.min(50, Math.max(1, Number(process.env['WORKER_CONCURRENCY']) || 4));
const dbPoolMax = Number(process.env['DATABASE_POOL_MAX']) || 10;
if (concurrency >= dbPoolMax) {
  log.warn('WORKER_CONCURRENCY meets or exceeds DATABASE_POOL_MAX; raise DATABASE_POOL_MAX to avoid pool starvation', {
    concurrency,
    dbPoolMax,
  });
}

export const worker = new Worker<{ eventId: string; replay?: boolean }>(
  cfg.queueName,
  async (job) => {
    const { eventId, replay } = job.data;
    const jobLog = log.child({ jobId: job.id, eventId });
    jobLog.info('Job started', { replay: Boolean(replay), attempt: job.attemptsMade + 1 });
    const started = Date.now();
    const result = await processEventJob(eventId, { replay });
    recordWorkerActivity();
    jobLog.info('Job finished', { ...result, ms: Date.now() - started });
    return result;
  },
  { connection, concurrency }
);

worker.on('failed', (job, err) => {
  log.error('Job failed', { jobId: job?.id, eventId: job?.data?.eventId, attempt: job?.attemptsMade }, err);
});

log.info('Worker listening', { queue: cfg.queueName, concurrency });

/** Refreshed on an interval so the container healthcheck can verify liveness under `read_only: true`. */
const HEALTH_FILE = process.env['WORKER_HEALTH_FILE'] || '/tmp/worker-healthy';
const HEALTH_INTERVAL_MS = 10_000;

function touchHealthFile(): void {
  try {
    writeFileSync(HEALTH_FILE, String(Date.now()));
  } catch {
    // Non-fatal on hosts without /tmp (e.g. local Windows dev).
  }
}

function removeHealthFile(): void {
  try {
    unlinkSync(HEALTH_FILE);
  } catch {
    // Ignore if already absent.
  }
}

touchHealthFile();
const healthTimer = setInterval(touchHealthFile, HEALTH_INTERVAL_MS);
healthTimer.unref();

/** Longest a shutdown waits for running work before giving up, so a stuck job can't block it. */
const SHUTDOWN_GRACE_MS = 30_000;

let shuttingDown = false;

const handleShutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(healthTimer);
  removeHealthFile();
  log.info('Shutting down', { signal });

  const finish = (async () => {
    // Stop taking new work first, then let what is running finish.
    stopWorkerHeartbeat();
    await Promise.all([worker.close(), stopOutboxPoller(), stopMaintenance(), stopLifecycle(), stopDemoCleanup()]);
    await connection.quit();
  })();
  const timeout = new Promise<'timeout'>((resolve) =>
    setTimeout(() => resolve('timeout'), SHUTDOWN_GRACE_MS).unref()
  );

  const outcome = await Promise.race([finish.then(() => 'done' as const), timeout]);
  if (outcome === 'timeout') {
    log.error('Work still running after the grace period, exiting anyway', {
      graceSeconds: SHUTDOWN_GRACE_MS / 1000,
    });
  }
  process.exit(outcome === 'done' ? 0 : 1);
};

process.on('SIGTERM', () => void handleShutdown('SIGTERM'));
process.on('SIGINT', () => void handleShutdown('SIGINT'));
