import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventData } from '@gami/rules';

interface DefinitionRow {
  id: string;
  projectId: string;
  key: string;
  name: string;
  triggerEvent: string;
  cadence: 'daily' | 'weekly';
  timeZone: string;
  freezeEvery: number;
  maxFreezes: number;
  enabled: boolean;
}

interface UserStreakRow {
  id: string;
  projectId: string;
  userId: string;
  definitionId: string;
  current: number;
  longest: number;
  lastPeriod: number | null;
  freezes: number;
  timeZone: string | null;
  lastActivityAt: Date | null;
  updatedAt?: Date;
}

const state = vi.hoisted(() => ({
  definitions: [] as DefinitionRow[],
  users: [] as Array<{ id: string; projectId: string; metadata: Record<string, unknown> | null }>,
  userStreaks: [] as UserStreakRow[],
  history: [] as Array<Record<string, unknown>>,
  derivedEvents: [] as Array<Record<string, unknown>>,
  outbox: [] as Array<Record<string, unknown>>,
}));

vi.mock('@gami/config', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('@gami/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/database')>();

  const makeHandle = () => {
    const handle = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === actual.streakDefinitions) {
              return Promise.resolve(state.definitions.filter((d) => d.enabled));
            }
            if (table === actual.endUsers) {
              return Promise.resolve(state.users);
            }
            if (table === actual.userStreaks) {
              return {
                for: () => Promise.resolve(state.userStreaks.map((r) => ({ ...r }))),
              };
            }
            return Promise.resolve([]);
          },
        }),
      }),
      insert: (table: unknown) => ({
        values: (val: Record<string, unknown>) => {
          if (table === actual.userStreaks) {
            return {
              onConflictDoNothing: async () => {
                const exists = state.userStreaks.some(
                  (r) =>
                    r.projectId === val['projectId'] &&
                    r.userId === val['userId'] &&
                    r.definitionId === val['definitionId']
                );
                if (!exists) {
                  state.userStreaks.push({
                    id: val['id'] as string,
                    projectId: val['projectId'] as string,
                    userId: val['userId'] as string,
                    definitionId: val['definitionId'] as string,
                    current: 0,
                    longest: 0,
                    lastPeriod: null,
                    freezes: 0,
                    timeZone: null,
                    lastActivityAt: null,
                  });
                }
                return [];
              },
            };
          }
          if (table === actual.streakHistory) {
            state.history.push(val);
            return Promise.resolve([]);
          }
          if (table === actual.events) {
            return {
              onConflictDoNothing: () => ({
                returning: async () => {
                  const dup = state.derivedEvents.some(
                    (e) => e['idempotencyKey'] === val['idempotencyKey']
                  );
                  if (dup) return [];
                  state.derivedEvents.push(val);
                  return [{ id: val['id'] as string }];
                },
              }),
            };
          }
          if (table === actual.eventOutbox) {
            state.outbox.push(val);
            return Promise.resolve([]);
          }
          return Promise.resolve([]);
        },
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: async () => {
            if (table === actual.userStreaks && state.userStreaks[0]) {
              Object.assign(state.userStreaks[0], values);
            }
            return [];
          },
        }),
      }),
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(handle),
    };
    return handle;
  };

  return {
    ...actual,
    db: makeHandle(),
  };
});

import { STREAK_EVENT_TYPE, processStreaksForEvent } from '../streak-processor.js';

describe('processStreaksForEvent', () => {
  const makeEvent = (
    id: string,
    occurredAt: string,
    overrides: Partial<EventData> = {}
  ): EventData => ({
    id,
    projectId: 'prj_1',
    userId: 'usr_1',
    type: 'lesson_completed',
    payload: {},
    occurredAt: new Date(occurredAt),
    ...overrides,
  });

  beforeEach(() => {
    state.definitions = [
      {
        id: 'def_daily',
        projectId: 'prj_1',
        key: 'daily_lesson',
        name: 'Daily Lesson',
        triggerEvent: 'lesson_completed',
        cadence: 'daily',
        timeZone: 'UTC',
        freezeEvery: 3,
        maxFreezes: 2,
        enabled: true,
      },
    ];
    state.users = [{ id: 'usr_1', projectId: 'prj_1', metadata: null }];
    state.userStreaks = [];
    state.history = [];
    state.derivedEvents = [];
    state.outbox = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ignores anonymous events, derived streak_updated events, missing definitions, and missing users', async () => {
    expect(
      await processStreaksForEvent(makeEvent('evt_anon', '2026-06-01T10:00:00Z', { userId: null }))
    ).toBe(0);
    expect(
      await processStreaksForEvent(
        makeEvent('evt_loop', '2026-06-01T10:00:00Z', { type: STREAK_EVENT_TYPE })
      )
    ).toBe(0);

    state.definitions = [];
    expect(await processStreaksForEvent(makeEvent('evt_no_def', '2026-06-01T10:00:00Z'))).toBe(0);

    state.definitions = [
      {
        id: 'def_daily',
        projectId: 'prj_1',
        key: 'daily_lesson',
        name: 'Daily Lesson',
        triggerEvent: 'lesson_completed',
        cadence: 'daily',
        timeZone: 'UTC',
        freezeEvery: 3,
        maxFreezes: 2,
        enabled: true,
      },
    ];
    state.users = [];
    expect(await processStreaksForEvent(makeEvent('evt_no_user', '2026-06-01T10:00:00Z'))).toBe(0);
    expect(state.userStreaks).toHaveLength(0);
  });

  it('handles daily streak start, same-period no-op, extend, freeze earn, freeze spend, and reset with pipeline notifications', async () => {
    // Day 1: start streak
    expect(await processStreaksForEvent(makeEvent('evt_d1', '2026-06-01T10:00:00Z'))).toBe(1);
    expect(state.userStreaks[0]).toMatchObject({ current: 1, longest: 1, freezes: 0 });
    expect(state.history.at(-1)).toMatchObject({ change: 'started', current: 1 });
    expect(state.derivedEvents.at(-1)).toMatchObject({
      type: 'streak_updated',
      idempotencyKey: 'streak:def_daily:evt_d1',
      payload: expect.objectContaining({
        streak: 'daily_lesson',
        change: 'started',
        current: 1,
        sourceEventId: 'evt_d1',
      }),
    });
    expect(state.outbox).toHaveLength(1);

    // Day 1 again: same_period -> no change, no extra history/outbox
    expect(await processStreaksForEvent(makeEvent('evt_d1_b', '2026-06-01T22:00:00Z'))).toBe(0);
    expect(state.history).toHaveLength(1);
    expect(state.outbox).toHaveLength(1);

    // Day 2: extend
    expect(await processStreaksForEvent(makeEvent('evt_d2', '2026-06-02T09:00:00Z'))).toBe(1);
    expect(state.userStreaks[0]).toMatchObject({ current: 2, longest: 2, freezes: 0 });
    expect(state.history.at(-1)).toMatchObject({ change: 'extended', current: 2 });

    // Day 3: extend + earn 1 freeze (freezeEvery = 3)
    expect(await processStreaksForEvent(makeEvent('evt_d3', '2026-06-03T09:00:00Z'))).toBe(1);
    expect(state.userStreaks[0]).toMatchObject({ current: 3, longest: 3, freezes: 1 });
    expect(state.history.at(-1)).toMatchObject({
      change: 'extended',
      current: 3,
      freezesEarned: 1,
      freezesUsed: 0,
    });

    // Out-of-order older event (Day 2): ignored
    expect(await processStreaksForEvent(makeEvent('evt_old', '2026-06-02T12:00:00Z'))).toBe(0);
    expect(state.userStreaks[0]?.current).toBe(3);

    // Skip Day 4, act on Day 5 -> 1 missed day covered by 1 freeze
    expect(await processStreaksForEvent(makeEvent('evt_d5', '2026-06-05T09:00:00Z'))).toBe(1);
    expect(state.userStreaks[0]).toMatchObject({ current: 4, longest: 4, freezes: 0 });
    expect(state.history.at(-1)).toMatchObject({
      change: 'frozen',
      current: 4,
      freezesUsed: 1,
      freezesEarned: 0,
    });
    expect(state.derivedEvents.at(-1)?.['payload']).toMatchObject({
      change: 'frozen',
      freezesUsed: 1,
      current: 4,
    });

    // Skip Day 6 with 0 freezes left, act on Day 7 -> reset (brokenStreak = 4, longest stays 4)
    expect(await processStreaksForEvent(makeEvent('evt_d7', '2026-06-07T09:00:00Z'))).toBe(1);
    expect(state.userStreaks[0]).toMatchObject({ current: 1, longest: 4, freezes: 0 });
    expect(state.history.at(-1)).toMatchObject({
      change: 'reset',
      current: 1,
      brokenStreak: 4,
    });
    expect(state.derivedEvents.at(-1)?.['payload']).toMatchObject({
      change: 'reset',
      brokenStreak: 4,
      current: 1,
      longest: 4,
    });
    expect(state.outbox).toHaveLength(5);
  });

  it('supports weekly streaks and respects timezone precedence over invalid values', async () => {
    state.definitions = [
      {
        id: 'def_weekly',
        projectId: 'prj_1',
        key: 'weekly_goal',
        name: 'Weekly Goal',
        triggerEvent: 'lesson_completed',
        cadence: 'weekly',
        timeZone: 'UTC',
        freezeEvery: 2,
        maxFreezes: 1,
        enabled: true,
      },
    ];
    // User profile has Tokyo (+9).
    state.users = [
      { id: 'usr_1', projectId: 'prj_1', metadata: { timezone: 'Asia/Tokyo' } },
    ];

    // Sunday 2026-06-07 20:00 UTC is Monday 2026-06-08 05:00 in Asia/Tokyo (week N+1).
    // Start on Monday 2026-06-01 10:00 UTC (week N in Tokyo as well).
    expect(
      await processStreaksForEvent(
        makeEvent('evt_w1', '2026-06-01T10:00:00Z', { payload: { timezone: 'Invalid/Zone' } })
      )
    ).toBe(1);
    expect(state.userStreaks[0]).toMatchObject({ current: 1, timeZone: 'Asia/Tokyo' });

    // Sunday 2026-06-07T20:00:00Z falls on Monday morning in Tokyo -> extends weekly streak and earns freeze.
    expect(await processStreaksForEvent(makeEvent('evt_w2', '2026-06-07T20:00:00Z'))).toBe(1);
    expect(state.userStreaks[0]).toMatchObject({ current: 2, freezes: 1 });
    expect(state.history.at(-1)).toMatchObject({
      change: 'extended',
      current: 2,
      freezesEarned: 1,
    });

    // Event timezone overrides user profile timezone when valid; skip 1 week -> frozen.
    expect(
      await processStreaksForEvent(
        makeEvent('evt_w4', '2026-06-22T12:00:00Z', { payload: { timezone: 'America/New_York' } })
      )
    ).toBe(1);
    expect(state.userStreaks[0]).toMatchObject({
      current: 3,
      freezes: 0,
      timeZone: 'America/New_York',
    });
    expect(state.history.at(-1)).toMatchObject({ change: 'frozen', freezesUsed: 1 });
  });
});
