import type { EventData } from '@gami/rules';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface AchievementRow {
  id: string;
  projectId: string;
  key: string;
  name: string;
  iconUrl: string | null;
  enabled: boolean;
  criteria: Record<string, unknown>;
  tiers: Array<{ name: string; target: number; xp?: number }>;
}

interface ProgressRow {
  id: string;
  projectId: string;
  userId: string;
  achievementId: string;
  value: number;
  tier: number;
  updatedAt?: Date;
}

const state = vi.hoisted(() => ({
  achievements: [] as AchievementRow[],
  progress: new Map<string, ProgressRow>(),
  counts: new Map<string, number>(),
  grantedTier1: [] as Array<{ projectId: string; userId: string; achievementKey: string; eventId: string }>,
  notifications: [] as Array<{ userId: string; sourceType: string; sourceId: string }>,
  webhooks: [] as Array<{ userId: string; eventId: string; eventType: string }>,
  xpAwards: [] as Array<{ projectId: string; userId: string; amount: number; idempotencyKey: string }>,
  xpIdempotencyKeys: new Set<string>(),
  xpTotals: new Map<string, number>(),
  /** Simulates a crash/retry where a locked row is re-read with a stale tier value. */
  freezeTierUpdates: false,
}));

const progressKey = (projectId: string, userId: string, achievementId: string) =>
  `${projectId}:${userId}:${achievementId}`;

vi.mock('@gami/config', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('@gami/notifications', () => ({
  createNotificationIntent: vi.fn(
    async (_tx: unknown, input: { userId: string; sourceType: string; sourceId: string }) => {
      state.notifications.push({
        userId: input.userId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
      });
    }
  ),
}));

vi.mock('@gami/webhooks', () => ({
  createWebhookDelivery: vi.fn(
    async (_tx: unknown, input: { userId: string; eventId: string; eventType: string }) => {
      state.webhooks.push({
        userId: input.userId,
        eventId: input.eventId,
        eventType: input.eventType,
      });
    }
  ),
}));

vi.mock('@gami/rewards', () => ({
  grantAchievement: vi.fn(
    async (
      _tx: unknown,
      input: { projectId: string; userId: string; achievementKey: string; eventId: string }
    ) => {
      state.grantedTier1.push(input);
    }
  ),
  awardXp: vi.fn(
    async (
      _tx: unknown,
      input: { projectId: string; userId: string; amount: number; idempotencyKey: string }
    ) => {
      state.xpAwards.push({
        projectId: input.projectId,
        userId: input.userId,
        amount: input.amount,
        idempotencyKey: input.idempotencyKey,
      });
      // Mirrors unique (projectId, idempotencyKey) enforcement in awardXp.
      const dedupeKey = `${input.projectId}:${input.idempotencyKey}`;
      if (state.xpIdempotencyKeys.has(dedupeKey)) {
        return { awarded: false };
      }
      state.xpIdempotencyKeys.add(dedupeKey);
      state.xpTotals.set(input.userId, (state.xpTotals.get(input.userId) ?? 0) + input.amount);
      return { awarded: true };
    }
  ),
}));

vi.mock('@gami/database', () => {
  const achievements = {
    id: 'achievements.id',
    projectId: 'achievements.projectId',
    enabled: 'achievements.enabled',
    criteria: 'achievements.criteria',
  };
  const userAchievementProgress = {
    id: 'userAchievementProgress.id',
    projectId: 'userAchievementProgress.projectId',
    userId: 'userAchievementProgress.userId',
    achievementId: 'userAchievementProgress.achievementId',
  };

  let activeUserId = '';
  let activeProjectId = '';
  let activeAchievementId = '';

  const makeHandle = () => {
    const handle = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === achievements) {
              return Promise.resolve(state.achievements.filter((a) => a.enabled));
            }
            if (table === userAchievementProgress) {
              return {
                for: () => {
                  const row = state.progress.get(
                    progressKey(activeProjectId, activeUserId, activeAchievementId)
                  );
                  return Promise.resolve(row ? [{ ...row }] : []);
                },
              };
            }
            return Promise.resolve([]);
          },
        }),
      }),
      insert: (table: unknown) => ({
        values: (val: Record<string, unknown>) => ({
          onConflictDoNothing: async () => {
            if (table === userAchievementProgress) {
              activeProjectId = val['projectId'] as string;
              activeUserId = val['userId'] as string;
              activeAchievementId = val['achievementId'] as string;
              const key = progressKey(activeProjectId, activeUserId, activeAchievementId);
              if (!state.progress.has(key)) {
                state.progress.set(key, {
                  id: val['id'] as string,
                  projectId: activeProjectId,
                  userId: activeUserId,
                  achievementId: activeAchievementId,
                  value: 0,
                  tier: 0,
                });
              }
            }
            return [];
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: async () => {
            if (table === userAchievementProgress && !state.freezeTierUpdates) {
              const key = progressKey(activeProjectId, activeUserId, activeAchievementId);
              const existing = state.progress.get(key);
              if (existing) {
                Object.assign(existing, values);
              }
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
    achievements,
    userAchievementProgress,
    db: makeHandle(),
    measureAggregate: vi.fn(async (input: { userId: string }) => state.counts.get(input.userId) ?? 0),
  };
});

import { processAchievementCriteriaForEvent } from '../achievement-progress.js';

describe('processAchievementCriteriaForEvent idempotency (AUD-910)', () => {
  const projectId = 'prj_1';
  const achievementId = 'ach_bookworm';

  const makeEvent = (id: string, userId: string): EventData => ({
    id,
    projectId,
    userId,
    type: 'lesson_done',
    payload: {},
    occurredAt: new Date('2026-06-01T12:00:00Z'),
  });

  beforeEach(() => {
    state.achievements = [
      {
        id: achievementId,
        projectId,
        key: 'bookworm',
        name: 'Bookworm',
        iconUrl: null,
        enabled: true,
        criteria: { event: 'lesson_done', metric: 'count', window: 'all_time', target: 1 },
        tiers: [
          { name: 'Silver', target: 2, xp: 100 },
          { name: 'Gold', target: 4, xp: 250 },
        ],
      },
    ];
    state.progress.clear();
    state.counts.clear();
    state.grantedTier1 = [];
    state.notifications = [];
    state.webhooks = [];
    state.xpAwards = [];
    state.xpIdempotencyKeys.clear();
    state.xpTotals.clear();
    state.freezeTierUpdates = false;
  });

  it('gives distinct bonus XP idempotency keys to two players unlocking Tier 2+ of the same achievement', async () => {
    state.counts.set('usr_alice', 4);
    state.counts.set('usr_bob', 4);

    await processAchievementCriteriaForEvent(makeEvent('evt_a1', 'usr_alice'));
    await processAchievementCriteriaForEvent(makeEvent('evt_b1', 'usr_bob'));

    expect(state.xpAwards.map((a) => ({ userId: a.userId, idempotencyKey: a.idempotencyKey }))).toEqual([
      { userId: 'usr_alice', idempotencyKey: `ach-tier:${achievementId}:usr_alice:2` },
      { userId: 'usr_alice', idempotencyKey: `ach-tier:${achievementId}:usr_alice:3` },
      { userId: 'usr_bob', idempotencyKey: `ach-tier:${achievementId}:usr_bob:2` },
      { userId: 'usr_bob', idempotencyKey: `ach-tier:${achievementId}:usr_bob:3` },
    ]);

    expect(state.xpTotals.get('usr_alice')).toBe(350);
    expect(state.xpTotals.get('usr_bob')).toBe(350);

    // Notification sourceIds and webhook eventIds also scope by userId.
    expect(state.notifications.map((n) => n.sourceId)).toEqual([
      `${achievementId}:usr_alice:2`,
      `${achievementId}:usr_alice:3`,
      `${achievementId}:usr_bob:2`,
      `${achievementId}:usr_bob:3`,
    ]);
    expect(state.webhooks.map((w) => w.eventId)).toEqual([
      `${achievementId}:usr_alice:2`,
      `${achievementId}:usr_alice:3`,
      `${achievementId}:usr_bob:2`,
      `${achievementId}:usr_bob:3`,
    ]);
  });

  it('reuses the same bonus XP idempotency key on retries for the same player and does not double-award', async () => {
    state.counts.set('usr_alice', 2);

    // Simulate a retry where the progress row tier update has not yet committed.
    state.freezeTierUpdates = true;
    await processAchievementCriteriaForEvent(makeEvent('evt_a1', 'usr_alice'));
    await processAchievementCriteriaForEvent(makeEvent('evt_a1', 'usr_alice'));

    const keys = state.xpAwards.map((a) => a.idempotencyKey);
    expect(keys).toEqual([
      `ach-tier:${achievementId}:usr_alice:2`,
      `ach-tier:${achievementId}:usr_alice:2`,
    ]);
    expect(state.xpTotals.get('usr_alice')).toBe(100);

    // Once the progress row commits, repeating the event does not call awardXp again.
    state.freezeTierUpdates = false;
    await processAchievementCriteriaForEvent(makeEvent('evt_a2', 'usr_alice'));
    expect(state.xpTotals.get('usr_alice')).toBe(100);

    const awardsAfterCommit = state.xpAwards.length;
    await processAchievementCriteriaForEvent(makeEvent('evt_a3', 'usr_alice'));
    expect(state.xpAwards).toHaveLength(awardsAfterCommit);
    expect(state.xpTotals.get('usr_alice')).toBe(100);
  });
});
