import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventData } from '@gami/rules';

const dialect = new PgDialect();
const compileSql = (expr?: SQL) => (expr ? dialect.sqlToQuery(expr) : { sql: '', params: [] as unknown[] });

const state = vi.hoisted(() => ({
  prizeRules: [] as Array<{
    id: string;
    projectId: string;
    name: string;
    period: string;
    fromRank: number;
    toRank: number;
    rewards: unknown[];
    lastPaidPeriod: string | null;
    enabled: boolean;
    createdAt: Date;
  }>,
  featureEnabledByProject: new Map<string, boolean>(),
  leaderboardEntries: [] as Array<{
    userId: string;
    externalId: string;
    rank: number;
    xp: number;
  }>,
  payoutKeys: new Set<string>(),
  updatedLastPaidPeriod: [] as Array<{ id: string; lastPaidPeriod: string }>,
  grantedPrizes: [] as Array<Record<string, unknown>>,
  notifications: [] as Array<Record<string, unknown>>,
  webhooks: [] as Array<Record<string, unknown>>,
  failGrantForUser: null as string | null,

  // Additional shared goal cases not covered in shared-goals.test.ts
  sharedGoals: [] as Array<{
    id: string;
    projectId: string;
    key: string;
    name: string;
    scope: 'community' | 'team';
    trigger: string;
    filters: unknown[] | null;
    amountField: string | null;
    target: number;
    startAt: Date | null;
    endAt: Date | null;
    rewards: unknown[];
    enabled: boolean;
  }>,
  teamMembers: [] as Array<{ projectId: string; userId: string; teamId: string }>,
  goalEvents: new Set<string>(),
  goalProgress: new Map<string, { id: string; progress: number; completedAt: Date | null }>(),
  dueGoalContributions: [] as Array<{
    contribution: { id: string; userId: string; scopeKey: string; paidAt: Date | null };
    goal: { id: string; projectId: string; name: string; rewards: unknown[] };
  }>,
  failGoalGrantForUser: null as string | null,
}));

const mocks = vi.hoisted(() => ({
  isFeatureEnabledForProject: vi.fn(),
  getLeaderboard: vi.fn(),
  grantPrizes: vi.fn(),
  createNotificationIntent: vi.fn(),
  createWebhookDelivery: vi.fn(),
}));

vi.mock('@gami/config', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('@gami/leaderboards', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/leaderboards')>();
  return {
    ...actual,
    getLeaderboard: mocks.getLeaderboard,
  };
});

vi.mock('@gami/rewards', () => ({
  describePrizes: (prizes: Array<{ type: string }>) => prizes.map((p) => p.type).join(', '),
  grantPrizes: mocks.grantPrizes,
}));

vi.mock('@gami/notifications', () => ({
  createNotificationIntent: mocks.createNotificationIntent,
}));

vi.mock('@gami/webhooks', () => ({
  createWebhookDelivery: mocks.createWebhookDelivery,
}));

vi.mock('@gami/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/database')>();

  const makeHandle = () => {
    const handle = {
      select: () => ({
        from: (table: unknown) => {
          const chain = {
            _where: undefined as SQL | undefined,
            innerJoin() {
              return chain;
            },
            where(cond?: SQL) {
              chain._where = cond;
              if (table === actual.leaderboardPrizes) {
                return Promise.resolve(state.prizeRules.filter((r) => r.enabled));
              }
              if (table === actual.sharedGoals) {
                return Promise.resolve(state.sharedGoals.filter((g) => g.enabled));
              }
              if (table === actual.teamMembers) {
                const { params } = compileSql(cond);
                const [projectId, userId] = params as [string, string];
                const found = state.teamMembers.find(
                  (m) => m.projectId === projectId && m.userId === userId
                );
                return Promise.resolve(found ? [{ teamId: found.teamId }] : []);
              }
              return chain;
            },
            limit() {
              return chain;
            },
            for() {
              if (table === actual.sharedGoalContributions) {
                const { sql: whereSql, params } = compileSql(chain._where);
                const tried = whereSql.includes('not in') ? (params as string[]) : [];
                const next = state.dueGoalContributions.find(
                  (item) =>
                    item.contribution.paidAt === null && !tried.includes(item.contribution.id)
                );
                return Promise.resolve(next ? [next] : []);
              }
              return Promise.resolve([]);
            },
          };
          return chain;
        },
      }),
      insert: (table: unknown) => ({
        values: (val: Record<string, unknown>) => ({
          onConflictDoNothing: () => {
            if (table === actual.sharedGoalProgress) {
              const key = `${val['goalId']}:${val['scopeKey']}`;
              if (!state.goalProgress.has(key)) {
                state.goalProgress.set(key, {
                  id: val['id'] as string,
                  progress: 0,
                  completedAt: null,
                });
              }
              return Promise.resolve([]);
            }
            return {
              returning: async () => {
                if (table === actual.leaderboardPayouts) {
                  const key = `${val['prizeId']}:${val['periodKey']}:${val['userId']}`;
                  if (state.payoutKeys.has(key)) return [];
                  state.payoutKeys.add(key);
                  return [{ id: val['id'] as string }];
                }
                if (table === actual.sharedGoalEvents) {
                  const key = `${val['goalId']}:${val['eventId']}`;
                  if (state.goalEvents.has(key)) return [];
                  state.goalEvents.add(key);
                  return [{ id: val['id'] as string }];
                }
                return [];
              },
            };
          },
          onConflictDoUpdate: async () => [],
        }),
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: (cond?: SQL) => {
            if (table === actual.leaderboardPrizes) {
              const { params } = compileSql(cond);
              state.updatedLastPaidPeriod.push({
                id: params[0] as string,
                lastPaidPeriod: values['lastPaidPeriod'] as string,
              });
              return Promise.resolve([]);
            }
            if (table === actual.sharedGoalProgress) {
              if ('progress' in values) {
                const amount = compileSql(values['progress'] as SQL).params[0] as number;
                const { params } = compileSql(cond);
                const [goalId, scopeKey] = params as [string, string];
                const row = state.goalProgress.get(`${goalId}:${scopeKey}`);
                return {
                  returning: async () => {
                    if (!row || row.completedAt !== null) return [];
                    row.progress += amount;
                    return [{ ...row }];
                  },
                };
              }
              if ('completedAt' in values) {
                const { params } = compileSql(cond);
                const [id] = params as [string];
                for (const row of state.goalProgress.values()) {
                  if (row.id === id) row.completedAt = values['completedAt'] as Date;
                }
                return Promise.resolve([]);
              }
            }
            if (table === actual.sharedGoalContributions) {
              const { params } = compileSql(cond);
              const [id] = params as [string];
              const hit = state.dueGoalContributions.find((item) => item.contribution.id === id);
              if (hit) hit.contribution.paidAt = values['paidAt'] as Date;
              return Promise.resolve([]);
            }
            return Promise.resolve([]);
          },
        }),
      }),
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
        const payoutSnapshot = new Set(state.payoutKeys);
        try {
          return await fn(handle);
        } catch (err) {
          state.payoutKeys = payoutSnapshot;
          throw err;
        }
      },
    };
    return handle;
  };

  return {
    ...actual,
    db: makeHandle(),
    isFeatureEnabledForProject: mocks.isFeatureEnabledForProject,
  };
});

import {
  closedPeriod,
  payGoalPrizes,
  payLeaderboardPrizes,
  processSharedGoalsForEvent,
} from '../mechanics.js';

describe('mechanics unit tests', () => {
  beforeEach(() => {
    state.prizeRules = [];
    state.featureEnabledByProject.clear();
    state.leaderboardEntries = [];
    state.payoutKeys.clear();
    state.updatedLastPaidPeriod = [];
    state.grantedPrizes = [];
    state.notifications = [];
    state.webhooks = [];
    state.failGrantForUser = null;

    state.sharedGoals = [];
    state.teamMembers = [];
    state.goalEvents.clear();
    state.goalProgress.clear();
    state.dueGoalContributions = [];
    state.failGoalGrantForUser = null;

    vi.clearAllMocks();
    mocks.isFeatureEnabledForProject.mockImplementation(
      async (projectId: string) => state.featureEnabledByProject.get(projectId) ?? true
    );
    mocks.getLeaderboard.mockImplementation(async () => ({
      entries: state.leaderboardEntries,
    }));
    mocks.grantPrizes.mockImplementation(async (_tx: unknown, input: Record<string, unknown>) => {
      if (state.failGrantForUser && input['userId'] === state.failGrantForUser) {
        throw new Error('currency deleted');
      }
      if (state.failGoalGrantForUser && input['userId'] === state.failGoalGrantForUser) {
        throw new Error('goal currency missing');
      }
      state.grantedPrizes.push(input);
    });
    mocks.createNotificationIntent.mockImplementation(
      async (_tx: unknown, input: Record<string, unknown>) => {
        state.notifications.push(input);
      }
    );
    mocks.createWebhookDelivery.mockImplementation(
      async (_tx: unknown, input: Record<string, unknown>) => {
        state.webhooks.push(input);
      }
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('closedPeriod', () => {
    it('computes the most recently ended daily, weekly, and monthly period boundaries', () => {
      // Wednesday 2026-06-03 10:00 UTC -> previous day is 2026-06-02
      const daily = closedPeriod('daily', new Date('2026-06-03T10:00:00Z'));
      expect(daily.key).toBe('2026-06-02');
      expect(daily.endedAt.toISOString()).toBe('2026-06-03T00:00:00.000Z');
      expect(daily.inside.toISOString()).toBe('2026-06-02T23:59:59.999Z');

      // Wednesday 2026-06-03 -> current week started Mon 2026-06-01; previous week started Mon 2026-05-25
      const weekly = closedPeriod('weekly', new Date('2026-06-03T10:00:00Z'));
      expect(weekly.key).toBe('2026-05-25');
      expect(weekly.endedAt.toISOString()).toBe('2026-06-01T00:00:00.000Z');

      // 2026-01-15 -> previous month is 2025-12-01
      const monthly = closedPeriod('monthly', new Date('2026-01-15T10:00:00Z'));
      expect(monthly.key).toBe('2025-12-01');
      expect(monthly.endedAt.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    });
  });

  describe('payLeaderboardPrizes', () => {
    const now = new Date('2026-06-03T10:00:00Z'); // closed daily = 2026-06-02, endedAt = 2026-06-03T00:00Z

    it('gates by leaderboard_prizes feature flag (cached per project) and skips invalid or already-paid rules', async () => {
      state.featureEnabledByProject.set('prj_off', false);
      state.prizeRules = [
        {
          id: 'lbp_off',
          projectId: 'prj_off',
          name: 'Off Prize',
          period: 'daily',
          fromRank: 1,
          toRank: 3,
          rewards: [{ type: 'xp', amount: 50 }],
          lastPaidPeriod: null,
          enabled: true,
          createdAt: new Date('2026-05-01T00:00:00Z'),
        },
        {
          id: 'lbp_off_2',
          projectId: 'prj_off',
          name: 'Off Prize 2',
          period: 'daily',
          fromRank: 1,
          toRank: 3,
          rewards: [{ type: 'xp', amount: 50 }],
          lastPaidPeriod: null,
          enabled: true,
          createdAt: new Date('2026-05-01T00:00:00Z'),
        },
        {
          id: 'lbp_bad_period',
          projectId: 'prj_1',
          name: 'Hourly',
          period: 'hourly',
          fromRank: 1,
          toRank: 1,
          rewards: [],
          lastPaidPeriod: null,
          enabled: true,
          createdAt: new Date('2026-05-01T00:00:00Z'),
        },
        {
          id: 'lbp_already',
          projectId: 'prj_1',
          name: 'Daily Top 3',
          period: 'daily',
          fromRank: 1,
          toRank: 3,
          rewards: [{ type: 'xp', amount: 50 }],
          lastPaidPeriod: '2026-06-02',
          enabled: true,
          createdAt: new Date('2026-05-01T00:00:00Z'),
        },
      ];

      expect(await payLeaderboardPrizes(now)).toBe(0);
      // Feature flag queried once for prj_off (cached across both rules).
      expect(mocks.isFeatureEnabledForProject).toHaveBeenCalledWith('prj_off', 'leaderboard_prizes');
      expect(mocks.isFeatureEnabledForProject).toHaveBeenCalledTimes(2);
      expect(mocks.getLeaderboard).not.toHaveBeenCalled();
    });

    it('marks newly created rules as paid for the closed period without paying retroactively', async () => {
      state.prizeRules = [
        {
          id: 'lbp_new',
          projectId: 'prj_1',
          name: 'New Daily Prize',
          period: 'daily',
          fromRank: 1,
          toRank: 3,
          rewards: [{ type: 'xp', amount: 100 }],
          lastPaidPeriod: null,
          enabled: true,
          // Created after 2026-06-03T00:00:00Z -> must not pay 2026-06-02
          createdAt: new Date('2026-06-03T01:00:00Z'),
        },
      ];

      expect(await payLeaderboardPrizes(now)).toBe(0);
      expect(mocks.getLeaderboard).not.toHaveBeenCalled();
      expect(state.updatedLastPaidPeriod).toEqual([
        { id: 'lbp_new', lastPaidPeriod: '2026-06-02' },
      ]);
    });

    it('pays eligible rank winners with xp > 0, emits notifications/webhooks, and leaves lastPaidPeriod unset on partial failure', async () => {
      state.prizeRules = [
        {
          id: 'lbp_top2',
          projectId: 'prj_1',
          name: 'Daily Podium',
          period: 'daily',
          fromRank: 1,
          toRank: 2,
          rewards: [{ type: 'xp', amount: 150 }],
          lastPaidPeriod: null,
          enabled: true,
          createdAt: new Date('2026-05-01T00:00:00Z'),
        },
      ];
      state.leaderboardEntries = [
        { userId: 'usr_1', externalId: 'ext_1', rank: 1, xp: 500 },
        { userId: 'usr_2', externalId: 'ext_2', rank: 2, xp: 300 },
        { userId: 'usr_3', externalId: 'ext_3', rank: 3, xp: 200 }, // rank > toRank
      ];

      // Fail usr_2 on first pass -> usr_1 paid, lastPaidPeriod NOT marked yet.
      state.failGrantForUser = 'usr_2';
      expect(await payLeaderboardPrizes(now)).toBe(1);
      expect(state.grantedPrizes).toHaveLength(1);
      expect(state.grantedPrizes[0]).toMatchObject({
        userId: 'usr_1',
        source: 'lbp:lbp_top2:2026-06-02:usr_1',
      });
      expect(state.webhooks[0]).toMatchObject({
        eventType: 'leaderboard.prize_paid',
        externalUserId: 'ext_1',
      });
      expect(state.updatedLastPaidPeriod).toHaveLength(0);

      // Next pass succeeds for usr_2, skips already-paid usr_1 via leaderboardPayouts conflict, and marks period closed.
      state.failGrantForUser = null;
      expect(await payLeaderboardPrizes(now)).toBe(1);
      expect(state.grantedPrizes).toHaveLength(2);
      expect(state.grantedPrizes[1]).toMatchObject({
        userId: 'usr_2',
        source: 'lbp:lbp_top2:2026-06-02:usr_2',
      });
      expect(state.updatedLastPaidPeriod).toEqual([
        { id: 'lbp_top2', lastPaidPeriod: '2026-06-02' },
      ]);
    });
  });

  describe('shared goals edge cases & payGoalPrizes retry', () => {
    const makeEvent = (id: string, payload: Record<string, unknown>): EventData => ({
      id,
      projectId: 'prj_1',
      userId: 'usr_1',
      type: 'workout_logged',
      payload,
      occurredAt: new Date('2026-06-03T10:00:00Z'),
    });

    it('handles community goals, time windows, condition filters, amountField flooring, and teamless skips', async () => {
      const now = new Date('2026-06-03T10:00:00Z');
      state.sharedGoals = [
        {
          id: 'goal_community',
          projectId: 'prj_1',
          key: 'comm-100',
          name: 'Community 100',
          scope: 'community',
          trigger: 'workout_logged',
          filters: [{ field: 'payload.mode', operator: 'equals', value: 'outdoor' }],
          amountField: 'payload.minutes',
          target: 100,
          startAt: new Date('2026-06-01T00:00:00Z'),
          endAt: new Date('2026-06-10T00:00:00Z'),
          rewards: [],
          enabled: true,
        },
        {
          id: 'goal_future',
          projectId: 'prj_1',
          key: 'future',
          name: 'Future Goal',
          scope: 'community',
          trigger: 'workout_logged',
          filters: null,
          amountField: null,
          target: 5,
          startAt: new Date('2026-06-05T00:00:00Z'),
          endAt: null,
          rewards: [],
          enabled: true,
        },
        {
          id: 'goal_team_none',
          projectId: 'prj_1',
          key: 'team-only',
          name: 'Team Only',
          scope: 'team',
          trigger: 'workout_logged',
          filters: null,
          amountField: null,
          target: 5,
          startAt: null,
          endAt: null,
          rewards: [],
          enabled: true,
        },
      ];

      // Filter mismatch & non-positive amount both result in 0 counted.
      expect(
        await processSharedGoalsForEvent(
          makeEvent('evt_bad_filter', { mode: 'indoor', minutes: 50 }),
          now
        )
      ).toEqual({ counted: 0, completed: 0 });
      expect(
        await processSharedGoalsForEvent(
          makeEvent('evt_zero', { mode: 'outdoor', minutes: 0 }),
          now
        )
      ).toEqual({ counted: 0, completed: 0 });

      // String numeric minutes = "105.9" -> floored to 105 -> completes community goal!
      const res = await processSharedGoalsForEvent(
        makeEvent('evt_finish', { mode: 'outdoor', minutes: '105.9' }),
        now
      );
      expect(res).toEqual({ counted: 1, completed: 1 });
      expect(state.goalProgress.get('goal_community:all')?.progress).toBe(105);
      expect(state.webhooks[0]).toMatchObject({
        eventType: 'goal.completed',
        eventId: 'goal:goal_community:all',
      });
    });

    it('skips failing prize rows via tried list in payGoalPrizes and omits notifications when prizes are empty', async () => {
      state.dueGoalContributions = [
        {
          contribution: { id: 'sgc_fail', userId: 'usr_bad', scopeKey: 'all', paidAt: null },
          goal: {
            id: 'goal_1',
            projectId: 'prj_1',
            name: 'Goal 1',
            rewards: [{ type: 'xp', amount: 10 }],
          },
        },
        {
          contribution: { id: 'sgc_empty', userId: 'usr_ok', scopeKey: 'all', paidAt: null },
          goal: {
            id: 'goal_2',
            projectId: 'prj_1',
            name: 'Goal 2',
            rewards: [],
          },
        },
      ];
      state.failGoalGrantForUser = 'usr_bad';

      const paid = await payGoalPrizes(10);

      // sgc_fail failed and was added to `tried`, sgc_empty succeeded without notification.
      expect(paid).toBe(1);
      expect(state.dueGoalContributions[0]?.contribution.paidAt).toBeNull();
      expect(state.dueGoalContributions[1]?.contribution.paidAt).not.toBeNull();
      expect(state.notifications).toHaveLength(0);
    });
  });
});
