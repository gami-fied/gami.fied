import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  staleIdsByTable: new Map<unknown, string[]>(),
  reclaimThrow: false,
  pollIntervalMs: 2000,
}));

const mocks = vi.hoisted(() => ({
  dispatchPendingOutboxEvents: vi.fn(),
  dispatchPendingChallengeRewards: vi.fn(),
  dispatchPendingNotifications: vi.fn(),
  dispatchPendingEmailNotifications: vi.fn(),
  dispatchPendingWebhooks: vi.fn(),
  dispatchPendingIntegrations: vi.fn(),
}));

vi.mock('@gami/config', () => ({
  createLogger: () => {
    const logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      child: () => logger,
    };
    return logger;
  },
}));

vi.mock('@gami/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/database')>();
  const db = {
    update: (table: unknown) => ({
      set: () => ({
        where: () => ({
          returning: async () => {
            if (state.reclaimThrow) {
              throw new Error('db connection lost');
            }
            const ids = state.staleIdsByTable.get(table) ?? [];
            return ids.map((id) => ({ id }));
          },
        }),
      }),
    }),
  };

  return {
    ...actual,
    db,
  };
});

vi.mock('@gami/queue', () => ({
  dispatchPendingOutboxEvents: mocks.dispatchPendingOutboxEvents,
  getQueueConfig: () => ({ pollIntervalMs: state.pollIntervalMs }),
}));

vi.mock('../challenge-processor.js', () => ({
  dispatchPendingChallengeRewards: mocks.dispatchPendingChallengeRewards,
}));

vi.mock('../notification-dispatcher.js', () => ({
  dispatchPendingNotifications: mocks.dispatchPendingNotifications,
}));

vi.mock('../email-notification-dispatcher.js', () => ({
  dispatchPendingEmailNotifications: mocks.dispatchPendingEmailNotifications,
}));

vi.mock('../webhook-dispatcher.js', () => ({
  dispatchPendingWebhooks: mocks.dispatchPendingWebhooks,
}));

vi.mock('../integration-dispatcher.js', () => ({
  dispatchPendingIntegrations: mocks.dispatchPendingIntegrations,
}));

describe('outbox-poller', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));

    state.staleIdsByTable.clear();
    state.reclaimThrow = false;
    state.pollIntervalMs = 2000;
    delete process.env['OUTBOX_STEP_TIMEOUT_MS'];

    vi.clearAllMocks();
    mocks.dispatchPendingOutboxEvents.mockResolvedValue(2);
    mocks.dispatchPendingChallengeRewards.mockResolvedValue({ completedCount: 1 });
    mocks.dispatchPendingNotifications.mockResolvedValue({ completedCount: 3 });
    mocks.dispatchPendingEmailNotifications.mockResolvedValue({ completedCount: 4 });
    mocks.dispatchPendingWebhooks.mockResolvedValue({ deliveredCount: 5 });
    mocks.dispatchPendingIntegrations.mockResolvedValue({ completed: 6 });
  });

  afterEach(async () => {
    const mod = await import('../outbox-poller.js');
    await mod.stopOutboxPoller();
    delete process.env['OUTBOX_STEP_TIMEOUT_MS'];
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('aborts the AbortSignal on step timeout and still executes remaining steps', async () => {
    process.env['OUTBOX_STEP_TIMEOUT_MS'] = '100';
    let capturedSignal: AbortSignal | undefined;

    mocks.dispatchPendingWebhooks.mockImplementation(
      (_limit: number, _now: unknown, opts?: { signal?: AbortSignal }) => {
        capturedSignal = opts?.signal;
        return new Promise(() => {
          // Intentionally never resolves so withStepTimeout triggers abort.
        });
      }
    );

    const { pollOutboxIteration } = await import('../outbox-poller.js');
    const iterationPromise = pollOutboxIteration(25);

    // Let preceding synchronous microtasks settle up to the webhook step.
    await vi.advanceTimersByTimeAsync(150);
    const result = await iterationPromise;

    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(true);
    expect(result).toEqual({
      publishedEventsCount: 2,
      completedChallengeRewardsCount: 1,
      completedNotificationsCount: 3,
      completedEmailNotificationsCount: 4,
      deliveredWebhooksCount: 0,
      completedIntegrationsCount: 6,
    });
    expect(mocks.dispatchPendingIntegrations).toHaveBeenCalledWith(25);
  });

  it('enforces a non-overlapping poll lock across concurrent iterations', async () => {
    let releaseOutbox!: (count: number) => void;
    mocks.dispatchPendingOutboxEvents.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          releaseOutbox = resolve;
        })
    );

    const { isOutboxPolling, pollOutboxIteration } = await import('../outbox-poller.js');

    expect(isOutboxPolling()).toBe(false);
    const first = pollOutboxIteration(50);
    // Reclaim runs 6 async DB updates before calling dispatchPendingOutboxEvents.
    for (let i = 0; i < 20 && mocks.dispatchPendingOutboxEvents.mock.calls.length === 0; i++) {
      await Promise.resolve();
    }
    expect(isOutboxPolling()).toBe(true);

    // Second overlapping call immediately returns all zeros without calling dispatchers.
    const secondResult = await pollOutboxIteration(50);
    expect(secondResult).toEqual({
      publishedEventsCount: 0,
      completedChallengeRewardsCount: 0,
      completedNotificationsCount: 0,
      completedEmailNotificationsCount: 0,
      deliveredWebhooksCount: 0,
      completedIntegrationsCount: 0,
    });
    expect(mocks.dispatchPendingOutboxEvents).toHaveBeenCalledTimes(1);

    releaseOutbox(7);
    const firstResult = await first;
    expect(firstResult.publishedEventsCount).toBe(7);
    expect(isOutboxPolling()).toBe(false);
  });

  it('throttles stale outbox reclamation to at most once every 60 seconds', async () => {
    const dbMod = await import('@gami/database');
    state.staleIdsByTable.set(dbMod.eventOutbox, ['eo_1']);
    state.staleIdsByTable.set(dbMod.challengeRewardOutbox, ['cro_1', 'cro_2']);
    state.staleIdsByTable.set(dbMod.notificationOutbox, ['no_1']);
    state.staleIdsByTable.set(dbMod.emailNotificationOutbox, ['eo_email_1']);
    state.staleIdsByTable.set(dbMod.webhookOutbox, ['who_1', 'who_2', 'who_3']);
    state.staleIdsByTable.set(dbMod.integrationDeliveries, ['int_1']);

    const { pollOutboxIteration, reclaimStaleOutboxRecords } = await import('../outbox-poller.js');

    // Direct call verifies counts across all 6 tables.
    const directStats = await reclaimStaleOutboxRecords();
    expect(directStats).toEqual({
      staleEventsCount: 1,
      staleChallengeRewardsCount: 2,
      staleNotificationsCount: 1,
      staleEmailNotificationsCount: 1,
      staleWebhooksCount: 3,
      staleIntegrationsCount: 1,
    });

    // Clear table mocks so we can count update calls cleanly via DB spy.
    state.staleIdsByTable.clear();

    // First poll triggers reclaim (6 tables updated -> dispatchPendingWebhooks uses skipReclaim: true).
    await pollOutboxIteration();
    expect(mocks.dispatchPendingWebhooks).toHaveBeenCalledWith(50, undefined, {
      skipReclaim: true,
      signal: expect.any(AbortSignal),
    });

    // Re-populate stale rows and advance only 30s -> reclaim must be throttled.
    state.staleIdsByTable.set(dbMod.eventOutbox, ['eo_late']);
    const updateSpy = vi.spyOn(dbMod.db, 'update');
    await vi.advanceTimersByTimeAsync(30_000);
    await pollOutboxIteration();
    expect(updateSpy).not.toHaveBeenCalled();

    // Advance another 30s (total 60s elapsed) -> reclaim runs again across all 6 tables.
    await vi.advanceTimersByTimeAsync(30_000);
    await pollOutboxIteration();
    expect(updateSpy).toHaveBeenCalledTimes(6);

    // Error inside reclaim is caught and returns zero counts safely.
    state.reclaimThrow = true;
    await expect(reclaimStaleOutboxRecords()).resolves.toEqual({
      staleEventsCount: 0,
      staleChallengeRewardsCount: 0,
      staleNotificationsCount: 0,
      staleEmailNotificationsCount: 0,
      staleWebhooksCount: 0,
      staleIntegrationsCount: 0,
    });
  });

  it('tracks isOutboxPollerActive across start/stop lifecycle and awaits in-flight poll on stop', async () => {
    let releasePoll!: (n: number) => void;
    mocks.dispatchPendingOutboxEvents.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          releasePoll = resolve;
        })
    );

    const { isOutboxPollerActive, isOutboxPolling, startOutboxPoller, stopOutboxPoller } =
      await import('../outbox-poller.js');

    expect(isOutboxPollerActive()).toBe(false);

    startOutboxPoller(1000, 20);
    expect(isOutboxPollerActive()).toBe(true);

    // Calling startOutboxPoller a second time is a no-op.
    startOutboxPoller(500, 10);
    expect(isOutboxPollerActive()).toBe(true);

    // Advance one interval so a poll begins and stays in flight.
    await vi.advanceTimersByTimeAsync(1000);
    expect(isOutboxPolling()).toBe(true);
    expect(mocks.dispatchPendingOutboxEvents).toHaveBeenCalledWith(20);

    // Another tick while polling must not launch a second overlapping run.
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.dispatchPendingOutboxEvents).toHaveBeenCalledTimes(1);

    let stopped = false;
    const stopPromise = stopOutboxPoller().then(() => {
      stopped = true;
    });

    // Timer is cleared immediately, but stop waits for the in-flight iteration.
    expect(isOutboxPollerActive()).toBe(false);
    await Promise.resolve();
    expect(stopped).toBe(false);

    releasePoll(1);
    await stopPromise;
    expect(stopped).toBe(true);
    expect(isOutboxPolling()).toBe(false);
  });
});
