import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dialect = new PgDialect();
const compileSql = (expr?: SQL) => (expr ? dialect.sqlToQuery(expr) : { sql: '', params: [] as unknown[] });

interface BoostRow {
  id: string;
  name: string;
  multiplier: number;
  enabled: boolean;
  startAt: Date | null;
  endAt: Date | null;
  daysOfWeek: number[] | null;
  fromHour: number | null;
  toHour: number | null;
  timeZone: string;
  eventTypes: string[] | null;
}

interface LimitRow {
  id: string;
  name: string;
  kind: 'xp_cap' | 'award_cap' | 'cooldown';
  period: 'day' | 'week' | 'month' | null;
  amount: number;
  ruleId: string | null;
  eventType: string | null;
  enabled: boolean;
}

const state = vi.hoisted(() => ({
  boostsLimitsEnabled: true,
  boosts: [] as BoostRow[],
  limits: [] as LimitRow[],
  usageQueue: [] as Array<{ xp: number; awards: number; lastAt: Date | string | null }>,
  executedSql: [] as string[],
  limitHits: [] as Array<Record<string, unknown>>,
  abuseSettings: null as {
    enabled: boolean;
    xpPerHour: number | null;
    eventsPerHour: number | null;
    autoHide: boolean;
  } | null,
  observedXpHour: 0,
  observedEventsHour: 0,
  recentFlags: [] as Array<{ id: string; userId: string; kind: string; createdAt: Date }>,
  insertedFlags: [] as Array<Record<string, unknown>>,
  hiddenUsers: [] as string[],
}));

const mocks = vi.hoisted(() => ({
  isFeatureEnabledForProject: vi.fn(),
}));

vi.mock('@gami/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/database')>();

  const makeHandle = () => {
    const handle = {
      select: () => ({
        from: (table: unknown) => ({
          where: (cond?: SQL) => {
            if (table === actual.xpBoosts) {
              return Promise.resolve(state.boosts.filter((b) => b.enabled));
            }
            if (table === actual.xpLimits) {
              return Promise.resolve(state.limits.filter((l) => l.enabled));
            }
            if (table === actual.abuseSettings) {
              return Promise.resolve(state.abuseSettings ? [state.abuseSettings] : []);
            }
            if (table === actual.xpLedger) {
              return Promise.resolve([{ total: state.observedXpHour }]);
            }
            if (table === actual.events) {
              return Promise.resolve([{ total: state.observedEventsHour }]);
            }
            if (table === actual.abuseFlags) {
              const { params } = compileSql(cond);
              const [, kind, since] = params as [string, string, string | Date | undefined];
              const sinceDate = since ? new Date(since) : undefined;
              return {
                limit: async () =>
                  state.recentFlags
                    .filter((f) => f.kind === kind && (!sinceDate || f.createdAt >= sinceDate))
                    .slice(0, 1)
                    .map((f) => ({ id: f.id })),
              };
            }
            return Promise.resolve([]);
          },
        }),
      }),
      insert: (table: unknown) => ({
        values: async (val: Record<string, unknown>) => {
          if (table === actual.xpLimitHits) {
            state.limitHits.push(val);
          } else if (table === actual.abuseFlags) {
            state.insertedFlags.push(val);
          }
          return [];
        },
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: async (cond?: SQL) => {
            if (table === actual.endUsers && values['rankingHidden'] === true) {
              const { params } = compileSql(cond);
              state.hiddenUsers.push((params[0] as string) ?? 'unknown');
            }
            return [];
          },
        }),
      }),
      execute: async (query: SQL) => {
        const compiled = compileSql(query);
        state.executedSql.push(compiled.sql);
        if (compiled.sql.includes('pg_advisory_xact_lock')) {
          return [];
        }
        const next = state.usageQueue.shift();
        return [next ?? { xp: 0, awards: 0, lastAt: null }];
      },
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(handle),
    };
    return handle;
  };

  return {
    ...actual,
    db: makeHandle(),
    isFeatureEnabledForProject: mocks.isFeatureEnabledForProject,
  };
});

import { db } from '@gami/database';
import { applyXpPolicy, recordLimitHits } from '../xp-policy.js';
import { checkVelocity } from '../abuse.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

describe('xp-policy & abuse checks', () => {
  const baseInput = {
    projectId: 'prj_1',
    userId: 'usr_1',
    eventType: 'lesson_completed',
    ruleId: 'rule_1',
    eventId: 'evt_1',
    amount: 100,
    occurredAt: new Date('2026-06-03T15:00:00Z'), // Wednesday (weekday=2) 15:00 UTC
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-03T15:00:00Z'));

    state.boostsLimitsEnabled = true;
    state.boosts = [];
    state.limits = [];
    state.usageQueue = [];
    state.executedSql = [];
    state.limitHits = [];
    state.abuseSettings = null;
    state.observedXpHour = 0;
    state.observedEventsHour = 0;
    state.recentFlags = [];
    state.insertedFlags = [];
    state.hiddenUsers = [];

    vi.clearAllMocks();
    mocks.isFeatureEnabledForProject.mockImplementation(async () => state.boostsLimitsEnabled);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('xp-policy.ts', () => {
    it('returns unmodified amount when boosts_limits feature is disabled', async () => {
      state.boostsLimitsEnabled = false;

      const result = await applyXpPolicy(db as unknown as Tx, baseInput);

      expect(result).toEqual({
        amount: 100,
        wanted: 100,
        boost: null,
        hits: [],
      });
      expect(state.executedSql).toHaveLength(0);
    });

    it('applies the strongest matching boost multiplier without stacking and skips lock when no limits apply', async () => {
      state.boosts = [
        {
          id: 'bst_weak',
          name: 'Weekend 1.5x',
          multiplier: 1.5,
          enabled: true,
          startAt: null,
          endAt: null,
          daysOfWeek: [2], // Wednesday
          fromHour: 14,
          toHour: 16,
          timeZone: 'UTC',
          eventTypes: ['lesson_completed'],
        },
        {
          id: 'bst_strong',
          name: 'Happy Hour 2.5x',
          multiplier: 2.5,
          enabled: true,
          startAt: new Date('2026-06-01T00:00:00Z'),
          endAt: new Date('2026-06-10T00:00:00Z'),
          daysOfWeek: null,
          fromHour: 22,
          toHour: 16, // wraps midnight: 15:00 is inside
          timeZone: 'UTC',
          eventTypes: null,
        },
        {
          id: 'bst_wrong_event',
          name: 'Quiz 4x',
          multiplier: 4,
          enabled: true,
          startAt: null,
          endAt: null,
          daysOfWeek: null,
          fromHour: null,
          toHour: null,
          timeZone: 'UTC',
          eventTypes: ['quiz_passed'],
        },
      ];
      // Limit scoped to a different rule -> should not apply or acquire lock.
      state.limits = [
        {
          id: 'lim_other',
          name: 'Other Rule Cap',
          kind: 'xp_cap',
          period: 'day',
          amount: 10,
          ruleId: 'rule_other',
          eventType: null,
          enabled: true,
        },
      ];

      const result = await applyXpPolicy(db as unknown as Tx, baseInput);

      expect(result).toEqual({
        amount: 250,
        wanted: 250,
        boost: { id: 'bst_strong', name: 'Happy Hour 2.5x', multiplier: 2.5 },
        hits: [],
      });
      expect(state.executedSql).toHaveLength(0);
    });

    it('enforces daily XP caps (partial allowance), award caps, and cooldowns with advisory lock and hit recording', async () => {
      state.boosts = [
        {
          id: 'bst_2x',
          name: 'Double XP',
          multiplier: 2,
          enabled: true,
          startAt: null,
          endAt: null,
          daysOfWeek: null,
          fromHour: null,
          toHour: null,
          timeZone: 'UTC',
          eventTypes: null,
        },
      ];
      state.limits = [
        {
          id: 'lim_daily',
          name: 'Daily XP Cap',
          kind: 'xp_cap',
          period: 'day',
          amount: 250,
          ruleId: null,
          eventType: 'lesson_completed',
          enabled: true,
        },
        {
          id: 'lim_awards',
          name: 'Hourly-style Award Cap',
          kind: 'award_cap',
          period: 'day',
          amount: 5,
          ruleId: 'rule_1',
          eventType: null,
          enabled: true,
        },
      ];
      // Daily XP used = 210 -> only 40 room left out of wanted=200; award count = 2 < 5
      state.usageQueue = [
        { xp: 210, awards: 2, lastAt: '2026-06-03T12:00:00Z' },
        { xp: 210, awards: 2, lastAt: '2026-06-03T12:00:00Z' },
      ];

      const partial = await applyXpPolicy(db as unknown as Tx, baseInput);
      expect(partial).toEqual({
        amount: 40,
        wanted: 200,
        boost: { id: 'bst_2x', name: 'Double XP', multiplier: 2 },
        hits: [{ limitId: 'lim_daily', limitName: 'Daily XP Cap', given: 40 }],
      });
      expect(state.executedSql.some((s) => s.includes('pg_advisory_xact_lock'))).toBe(true);

      await recordLimitHits(db as unknown as Tx, baseInput, partial.wanted, partial.hits);
      expect(state.limitHits).toHaveLength(1);
      expect(state.limitHits[0]).toMatchObject({
        projectId: 'prj_1',
        userId: 'usr_1',
        limitId: 'lim_daily',
        limitName: 'Daily XP Cap',
        wanted: 200,
        given: 40,
      });

      // Now add an active 60-second cooldown where lastAwardAt was 30 seconds ago -> 0 allowed.
      state.limits.push({
        id: 'lim_cd',
        name: 'Cooldown 60s',
        kind: 'cooldown',
        period: null,
        amount: 60,
        ruleId: null,
        eventType: null,
        enabled: true,
      });
      state.usageQueue = [
        { xp: 0, awards: 1, lastAt: '2026-06-03T14:59:30Z' },
        { xp: 0, awards: 1, lastAt: '2026-06-03T14:59:30Z' },
        { xp: 0, awards: 1, lastAt: '2026-06-03T14:59:30Z' },
      ];

      const cooled = await applyXpPolicy(db as unknown as Tx, baseInput);
      expect(cooled.amount).toBe(0);
      expect(cooled.hits).toEqual([{ limitId: 'lim_cd', limitName: 'Cooldown 60s', given: 0 }]);
    });
  });

  describe('abuse.ts', () => {
    it('returns 0 when settings are missing, disabled, or within velocity thresholds', async () => {
      const now = new Date('2026-06-03T15:00:00Z');
      expect(await checkVelocity('prj_1', 'usr_1', now)).toBe(0);

      state.abuseSettings = {
        enabled: false,
        xpPerHour: 1000,
        eventsPerHour: 50,
        autoHide: true,
      };
      expect(await checkVelocity('prj_1', 'usr_1', now)).toBe(0);

      state.abuseSettings = {
        enabled: true,
        xpPerHour: 1000,
        eventsPerHour: 50,
        autoHide: true,
      };
      state.observedXpHour = 1000; // equal to threshold, not strictly greater
      state.observedEventsHour = 50;
      expect(await checkVelocity('prj_1', 'usr_1', now)).toBe(0);
      expect(state.insertedFlags).toHaveLength(0);
    });

    it('creates velocity abuse flags, auto-hides rankings when configured, and deduplicates within an hour', async () => {
      const now = new Date('2026-06-03T15:00:00Z');
      state.abuseSettings = {
        enabled: true,
        xpPerHour: 1000,
        eventsPerHour: 50,
        autoHide: true,
      };
      state.observedXpHour = 1500;
      state.observedEventsHour = 75;

      // xp_velocity is new, event_velocity was already flagged 20 minutes ago.
      state.recentFlags = [
        {
          id: 'flg_prev',
          userId: 'usr_1',
          kind: 'event_velocity',
          createdAt: new Date('2026-06-03T14:40:00Z'),
        },
      ];

      const raised = await checkVelocity('prj_1', 'usr_1', now);

      expect(raised).toBe(1);
      expect(state.executedSql.some((s) => s.includes('pg_advisory_xact_lock'))).toBe(true);
      expect(state.insertedFlags).toHaveLength(1);
      expect(state.insertedFlags[0]).toMatchObject({
        projectId: 'prj_1',
        userId: 'usr_1',
        kind: 'xp_velocity',
        observed: 1500,
        threshold: 1000,
        autoHidden: true,
      });
      expect(state.hiddenUsers).toEqual(['usr_1']);

      // When autoHide is false, creates flag without hiding user.
      state.insertedFlags = [];
      state.hiddenUsers = [];
      state.recentFlags = [];
      state.abuseSettings = {
        enabled: true,
        xpPerHour: null,
        eventsPerHour: 50,
        autoHide: false,
      };

      const secondRaised = await checkVelocity('prj_1', 'usr_1', now);
      expect(secondRaised).toBe(1);
      expect(state.insertedFlags[0]).toMatchObject({
        kind: 'event_velocity',
        observed: 75,
        threshold: 50,
        autoHidden: false,
      });
      expect(state.hiddenUsers).toHaveLength(0);
    });
  });
});
