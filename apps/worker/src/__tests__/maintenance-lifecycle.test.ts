import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleCampaign } from '@gami/database';

const state = vi.hoisted(() => ({
  retentionSettings: {
    outboxDays: 14,
    ruleExecutionDays: 30,
    notificationDays: 60,
    eventDays: 90,
  },
  registrationSettings: {
    allowGlobalEmailNotifications: true,
  },
  redisLockResult: 'OK' as string | null,
  selectBatchesByTable: new Map<unknown, Array<Array<Record<string, unknown>>>>(),
  deletedIdsByTable: new Map<unknown, string[]>(),
  campaigns: [] as LifecycleCampaign[],
  campaignFeatureEnabled: true,
  projectName: 'Acme Quest',
  optedOutUsers: new Set<string>(),
  streakDefinition: null as Record<string, unknown> | null,
  streakRecipients: [] as Array<{ streak: Record<string, unknown>; email: string; name: string | null }>,
  weeklyActiveXp: [] as Array<{ userId: string; xp: number }>,
  endUsersRows: [] as Array<{ id: string; email: string | null; name: string | null }>,
  weeklyAwards: [] as Array<{ userId: string; total: number }>,
  weeklyStreaks: [] as Array<{ userId: string; best: number }>,
  xpBalances: [] as Array<{ userId: string; total: number }>,
  winbackLapsed: [] as Array<{ userId: string; lastSeen: Date }>,
  claimedSends: new Set<string>(),
  queuedEmails: [] as Array<Record<string, unknown>>,
  updatedLifecycleSends: [] as Array<Record<string, unknown>>,
}));

const mocks = vi.hoisted(() => ({
  redisSet: vi.fn(),
  expireLots: vi.fn(),
  warnExpiringLots: vi.fn(),
  closeEndedSeasons: vi.fn(),
  payLeaderboardPrizes: vi.fn(),
  payGoalPrizes: vi.fn(),
  isFeatureEnabledForProject: vi.fn(),
  getPlatformSettings: vi.fn(),
  renderLifecycleEmail: vi.fn(),
}));

vi.mock('@gami/config', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('@gami/queue', () => ({
  getRedisConnection: () => ({
    set: mocks.redisSet,
  }),
}));

vi.mock('@gami/rewards', () => ({
  expireLots: mocks.expireLots,
  warnExpiringLots: mocks.warnExpiringLots,
}));

vi.mock('@gami/leaderboards', () => ({
  closeEndedSeasons: mocks.closeEndedSeasons,
}));

vi.mock('../mechanics.js', () => ({
  payLeaderboardPrizes: mocks.payLeaderboardPrizes,
  payGoalPrizes: mocks.payGoalPrizes,
}));

vi.mock('@gami/notifications', () => ({
  renderLifecycleEmail: mocks.renderLifecycleEmail,
}));

vi.mock('@gami/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/database')>();

  const nextBatch = (table: unknown): Array<Record<string, unknown>> => {
    const queue = state.selectBatchesByTable.get(table);
    if (!queue || queue.length === 0) return [];
    return queue.shift() ?? [];
  };

  const makeHandle = () => {
    const handle = {
      select: (fields?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          const chain = {
            innerJoin: () => chain,
            where: () => {
              if (table === actual.lifecycleCampaigns) {
                return Promise.resolve(state.campaigns);
              }
              if (table === actual.projects) {
                return Promise.resolve([{ name: state.projectName }]);
              }
              if (table === actual.streakDefinitions) {
                return Promise.resolve(state.streakDefinition ? [state.streakDefinition] : []);
              }
              if (table === actual.endUsers) {
                return Promise.resolve(state.endUsersRows);
              }
              if (table === actual.userXpBalances) {
                return Promise.resolve(state.xpBalances);
              }
              return chain;
            },
            groupBy: () => {
              if (table === actual.xpLedger) return chain;
              if (table === actual.userAchievements) return Promise.resolve(state.weeklyAwards);
              if (table === actual.userStreaks) return Promise.resolve(state.weeklyStreaks);
              return Promise.resolve([]);
            },
            limit: () => {
              // Distinguish maintenance deleteInBatches ({ id: table.id }) from lifecycle queries.
              if (fields && 'id' in fields && Object.keys(fields).length === 1) {
                return Promise.resolve(nextBatch(table));
              }
              if (table === actual.userStreaks) {
                return Promise.resolve(state.streakRecipients);
              }
              if (table === actual.xpLedger) {
                return Promise.resolve(state.weeklyActiveXp);
              }
              return Promise.resolve([]);
            },
          };
          return chain;
        },
      }),
      selectDistinct: () => ({
        from: (table: unknown) => ({
          where: async () => {
            if (table === actual.notificationPreferences) {
              return [...state.optedOutUsers].map((userId) => ({ userId }));
            }
            return [];
          },
        }),
      }),
      delete: (table: unknown) => ({
        where: async () => {
          const existing = state.deletedIdsByTable.get(table) ?? [];
          // Each batch we popped in select corresponds to one delete call.
          existing.push('batch');
          state.deletedIdsByTable.set(table, existing);
          return [];
        },
      }),
      insert: (table: unknown) => ({
        values: (val: Record<string, unknown>) => {
          if (table === actual.lifecycleSends) {
            return {
              onConflictDoNothing: () => ({
                returning: async () => {
                  const key = `${val['campaignId']}:${val['userId']}:${val['periodKey']}`;
                  if (state.claimedSends.has(key)) return [];
                  state.claimedSends.add(key);
                  return [{ id: val['id'] as string }];
                },
              }),
            };
          }
          if (table === actual.emailNotificationOutbox) {
            state.queuedEmails.push(val);
            return Promise.resolve([]);
          }
          return Promise.resolve([]);
        },
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: async () => {
            if (table === actual.lifecycleSends) {
              state.updatedLifecycleSends.push(values);
            }
            return [];
          },
        }),
      }),
      execute: async () => state.winbackLapsed,
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(handle),
    };
    return handle;
  };

  return {
    ...actual,
    db: makeHandle(),
    getPlatformSettings: mocks.getPlatformSettings,
    isFeatureEnabledForProject: mocks.isFeatureEnabledForProject,
  };
});

import * as dbSchema from '@gami/database';
import { pruneExpiredData, startMaintenance, stopMaintenance } from '../maintenance.js';
import {
  runCampaign,
  runLifecycleCampaigns,
  startLifecycle,
  stopLifecycle,
} from '../lifecycle.js';

describe('maintenance & lifecycle workers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-07T19:00:00Z')); // Sunday 19:00 UTC

    state.retentionSettings = {
      outboxDays: 14,
      ruleExecutionDays: 30,
      notificationDays: 60,
      eventDays: 90,
    };
    state.registrationSettings = { allowGlobalEmailNotifications: true };
    state.redisLockResult = 'OK';
    state.selectBatchesByTable.clear();
    state.deletedIdsByTable.clear();
    state.campaigns = [];
    state.campaignFeatureEnabled = true;
    state.projectName = 'Acme Quest';
    state.optedOutUsers.clear();
    state.streakDefinition = null;
    state.streakRecipients = [];
    state.weeklyActiveXp = [];
    state.endUsersRows = [];
    state.weeklyAwards = [];
    state.weeklyStreaks = [];
    state.xpBalances = [];
    state.winbackLapsed = [];
    state.claimedSends.clear();
    state.queuedEmails = [];
    state.updatedLifecycleSends = [];

    vi.clearAllMocks();
    mocks.redisSet.mockImplementation(async () => state.redisLockResult);
    mocks.getPlatformSettings.mockImplementation(async (scope: string) =>
      scope === 'retention' ? state.retentionSettings : state.registrationSettings
    );
    mocks.isFeatureEnabledForProject.mockImplementation(async () => state.campaignFeatureEnabled);
    mocks.renderLifecycleEmail.mockImplementation(
      (tmpl: { subject: string; body: string }, vars: Record<string, string>) => ({
        subject: `${tmpl.subject} (${vars['name']})`,
        htmlBody: `<p>${tmpl.body}</p>`,
        textBody: tmpl.body,
      })
    );
    mocks.expireLots.mockResolvedValue(2);
    mocks.warnExpiringLots.mockResolvedValue(3);
    mocks.closeEndedSeasons.mockResolvedValue(1);
    mocks.payLeaderboardPrizes.mockResolvedValue(4);
    mocks.payGoalPrizes.mockResolvedValue(5);
  });

  afterEach(async () => {
    await stopMaintenance();
    await stopLifecycle();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('maintenance.ts', () => {
    it('deletes expired records in 5000-row batches and skips disabled retention tables', async () => {
      const fullBatch = Array.from({ length: 5000 }, (_, i) => ({ id: `wh_${i}` }));
      state.selectBatchesByTable.set(dbSchema.webhookOutbox, [
        fullBatch,
        [{ id: 'wh_5000' }, { id: 'wh_5001' }],
      ]);
      state.selectBatchesByTable.set(dbSchema.eventOutbox, [[{ id: 'eo_1' }, { id: 'eo_2' }]]);
      state.selectBatchesByTable.set(dbSchema.events, [[{ id: 'evt_1' }]]);

      // Disable ruleExecutionDays and notificationDays; keep eventDays = 90.
      state.retentionSettings = {
        outboxDays: 14,
        ruleExecutionDays: 0,
        notificationDays: 0,
        eventDays: 90,
      };

      const deleted = await pruneExpiredData(new Date('2026-06-07T19:00:00Z'));

      expect(deleted).toEqual({
        webhookOutbox: 5002,
        integrationDeliveries: 0,
        emailNotificationOutbox: 0,
        notificationOutbox: 0,
        eventOutbox: 2,
        challengeRewardOutbox: 0,
        events: 1,
      });
      expect(deleted['ruleExecutions']).toBeUndefined();
      expect(deleted['notifications']).toBeUndefined();
      expect(state.deletedIdsByTable.get(dbSchema.webhookOutbox)).toHaveLength(2);
    });

    it('acquires Redis distributed lock before pruning during scheduled maintenance', async () => {
      state.redisLockResult = null;
      const selectSpy = vi.spyOn(dbSchema.db, 'select');

      startMaintenance();
      await Promise.resolve();
      await stopMaintenance();

      expect(mocks.redisSet).toHaveBeenCalledWith(
        'maintenance:retention:lock',
        '1',
        'EX',
        6 * 60 * 60 - 60,
        'NX'
      );
      expect(selectSpy).not.toHaveBeenCalled();

      state.redisLockResult = 'OK';
      startMaintenance();
      await vi.advanceTimersByTimeAsync(0);
      await stopMaintenance();

      expect(mocks.getPlatformSettings).toHaveBeenCalledWith('retention');
    });
  });

  describe('lifecycle.ts', () => {
    const makeCampaign = (
      kind: string,
      config: Record<string, unknown>,
      id = `cmp_${kind}`
    ): LifecycleCampaign =>
      ({
        id,
        projectId: 'prj_1',
        kind,
        name: kind,
        subject: `Subject ${kind}`,
        body: `Body ${kind}`,
        config,
        enabled: true,
        createdAt: new Date('2026-05-01T00:00:00Z'),
        updatedAt: new Date('2026-05-01T00:00:00Z'),
      }) as LifecycleCampaign;

    it('respects global email toggle and feature flag gating, and prevents duplicate sends and opt-outs', async () => {
      state.registrationSettings.allowGlobalEmailNotifications = false;
      expect(await runLifecycleCampaigns()).toEqual({});

      state.registrationSettings.allowGlobalEmailNotifications = true;
      state.campaignFeatureEnabled = false;
      const campaign = makeCampaign('streak_reminder', { streak: 'daily', sendAfterHour: 18 });
      expect(await runCampaign(campaign, new Date('2026-06-07T19:00:00Z'))).toBe(0);
      expect(mocks.isFeatureEnabledForProject).toHaveBeenCalledWith('prj_1', 'campaigns');

      // Unknown kind returns 0 cleanly.
      state.campaignFeatureEnabled = true;
      expect(await runCampaign(makeCampaign('unknown_kind', {}), new Date())).toBe(0);
    });

    it('queues streak_reminder emails only for alive at-risk users past sendAfterHour and respects opt-outs', async () => {
      const now = new Date('2026-06-07T19:00:00Z'); // UTC day = 20611 (June 7), hour 19
      // 1970-01-01 -> 2026-06-07: compute periodIndex for yesterday (June 6) using UTC day.
      const yesterdayPeriod = Math.floor(Date.UTC(2026, 5, 6) / 86_400_000);
      const todayPeriod = yesterdayPeriod + 1;

      state.streakDefinition = {
        id: 'def_1',
        projectId: 'prj_1',
        key: 'daily',
        name: 'Daily Practice',
        cadence: 'daily',
        timeZone: 'UTC',
        freezeEvery: 0,
        maxFreezes: 0,
        enabled: true,
      };
      state.streakRecipients = [
        // Eligible: acted yesterday, hour 19 >= 18
        {
          streak: {
            userId: 'usr_1',
            current: 5,
            longest: 5,
            lastPeriod: yesterdayPeriod,
            freezes: 0,
            timeZone: 'UTC',
          },
          email: 'u1@example.com',
          name: 'Ada',
        },
        // Opted out: acted yesterday, but in notificationPreferences opt-out set
        {
          streak: {
            userId: 'usr_opted_out',
            current: 4,
            longest: 4,
            lastPeriod: yesterdayPeriod,
            freezes: 0,
            timeZone: 'UTC',
          },
          email: 'u2@example.com',
          name: 'Bob',
        },
        // Already completed today -> not at risk
        {
          streak: {
            userId: 'usr_safe',
            current: 3,
            longest: 3,
            lastPeriod: todayPeriod,
            freezes: 0,
            timeZone: 'UTC',
          },
          email: 'u3@example.com',
          name: 'Carl',
        },
        // Too early in local timezone (America/Los_Angeles is 12:00 < 18)
        {
          streak: {
            userId: 'usr_early',
            current: 3,
            longest: 3,
            lastPeriod: yesterdayPeriod,
            freezes: 0,
            timeZone: 'America/Los_Angeles',
          },
          email: 'u4@example.com',
          name: 'Dana',
        },
      ];
      state.optedOutUsers.add('usr_opted_out');

      const campaign = makeCampaign('streak_reminder', { streak: 'daily', sendAfterHour: 18 });
      const firstRun = await runCampaign(campaign, now);
      expect(firstRun).toBe(1);
      expect(state.queuedEmails).toHaveLength(1);
      expect(state.queuedEmails[0]).toMatchObject({
        userId: 'usr_1',
        recipientEmail: 'u1@example.com',
        status: 'pending',
      });
      expect(mocks.renderLifecycleEmail).toHaveBeenCalledWith(
        { subject: campaign.subject, body: campaign.body },
        expect.objectContaining({
          name: 'Ada',
          app_name: 'Acme Quest',
          streak_name: 'Daily Practice',
          streak_days: '5',
          streak_unit: 'day',
        }),
        'Acme Quest'
      );

      // Re-running in the same period is idempotent via lifecycleSends conflict check.
      const secondRun = await runCampaign(campaign, now);
      expect(secondRun).toBe(0);
      expect(state.queuedEmails).toHaveLength(1);
    });

    it('queues weekly_recap within its scheduled window and winback for lapsed users', async () => {
      // Sunday 2026-06-07T19:00:00Z -> mondayIndex=6, weekday=6 (Sunday), hour=9 -> scheduled 2026-06-07T09:00Z (10h ago)
      const sundayNow = new Date('2026-06-07T19:00:00Z');
      state.weeklyActiveXp = [
        { userId: 'usr_1', xp: 1250 },
        { userId: 'usr_zero', xp: 0 },
      ];
      state.endUsersRows = [
        { id: 'usr_1', email: 'u1@example.com', name: null },
        { id: 'usr_zero', email: 'u0@example.com', name: 'Zero' },
      ];
      state.weeklyAwards = [{ userId: 'usr_1', total: 2 }];
      state.weeklyStreaks = [{ userId: 'usr_1', best: 6 }];
      state.xpBalances = [{ userId: 'usr_1', total: 4200 }];

      const recapCampaign = makeCampaign('weekly_recap', { weekday: 6, hour: 9 });
      expect(await runCampaign(recapCampaign, sundayNow)).toBe(1);
      expect(mocks.renderLifecycleEmail).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({
          name: 'there',
          xp_week: '1,250',
          achievements_week: '2',
          best_streak: '6',
          xp_total: '4,200',
        }),
        'Acme Quest'
      );

      // Outside window (before scheduled hour) returns 0.
      expect(
        await runCampaign(recapCampaign, new Date('2026-06-07T08:30:00Z'))
      ).toBe(0);

      // Winback campaign
      state.winbackLapsed = [{ userId: 'usr_lapsed', lastSeen: new Date('2026-05-18T12:00:00Z') }];
      state.endUsersRows = [{ id: 'usr_lapsed', email: 'lapsed@example.com', name: 'Eve' }];
      state.xpBalances = [{ userId: 'usr_lapsed', total: 800 }];

      const winbackCampaign = makeCampaign('winback', { inactiveDays: 14, maxDays: 90 });
      expect(await runCampaign(winbackCampaign, sundayNow)).toBe(1);
      expect(mocks.renderLifecycleEmail).toHaveBeenLastCalledWith(
        expect.any(Object),
        expect.objectContaining({
          name: 'Eve',
          days_away: '20',
          xp_total: '800',
        }),
        'Acme Quest'
      );
    });

    it('runs scheduled lifecycle sweep after 60s delay covering expiring lots, seasons, and prizes', async () => {
      state.campaigns = [];
      startLifecycle();

      // Before 60s, sweep has not run.
      expect(mocks.expireLots).not.toHaveBeenCalled();

      // At 60s, initial delayed pass fires and executes full sweep.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mocks.redisSet).toHaveBeenCalledWith('lifecycle:run:lock', '1', 'EX', 570, 'NX');
      expect(mocks.expireLots).toHaveBeenCalledTimes(1);
      expect(mocks.warnExpiringLots).toHaveBeenCalledTimes(1);
      expect(mocks.closeEndedSeasons).toHaveBeenCalledTimes(1);
      expect(mocks.payLeaderboardPrizes).toHaveBeenCalledTimes(1);
      expect(mocks.payGoalPrizes).toHaveBeenCalledWith(5000);

      // If Redis lock is held by another worker on next 10-minute interval, sweep is skipped.
      state.redisLockResult = null;
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(mocks.expireLots).toHaveBeenCalledTimes(1);
      expect(mocks.warnExpiringLots).toHaveBeenCalledTimes(1);
      expect(mocks.closeEndedSeasons).toHaveBeenCalledTimes(1);
    });
  });
});
