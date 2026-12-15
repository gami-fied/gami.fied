import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Achievement } from '@gami/database';

const { mockDb, mockCreateNotificationIntent, mockCreateWebhookDelivery } = vi.hoisted(() => ({
  mockDb: { instance: null as any },
  mockCreateNotificationIntent: vi.fn().mockResolvedValue(undefined),
  mockCreateWebhookDelivery: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@gami/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/database')>();
  const { MockDb } = await import('./mock-db.js');
  mockDb.instance = new MockDb();
  return { ...actual, db: mockDb.instance.db };
});

vi.mock('@gami/notifications', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/notifications')>();
  return {
    ...actual,
    createNotificationIntent: mockCreateNotificationIntent,
  };
});

vi.mock('@gami/webhooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/webhooks')>();
  return {
    ...actual,
    createWebhookDelivery: mockCreateWebhookDelivery,
  };
});

import { achievements, userAchievements } from '@gami/database';
import { grantAchievement } from '../grant-achievement.js';
import type { MockDb } from './mock-db.js';

function getDb(): MockDb {
  return mockDb.instance;
}

const sampleAchievement: Achievement = {
  id: 'ach_1',
  projectId: 'prj_1',
  key: 'first_win',
  name: 'First Win',
  description: 'Win your first game',
  iconUrl: 'https://example.com/badge.png',
  category: 'general',
  points: 100,
  secret: false,
  enabled: true,
  criteria: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

describe('grantAchievement', () => {
  afterEach(() => {
    getDb().reset();
    vi.clearAllMocks();
  });

  it('grants an enabled achievement and creates notification and webhook', async () => {
    getDb().queue('select', achievements, [sampleAchievement]);
    getDb().queue('insert', userAchievements, [{ id: 'uach_1' }]);

    const res = await grantAchievement(getDb().tx, {
      projectId: 'prj_1',
      userId: 'usr_1',
      achievementKey: 'first_win',
      eventId: 'evt_1',
      ruleExecutionId: 'rex_1',
      metadata: { matchId: 'm_9' },
    });

    expect(res).toEqual({
      duplicate: false,
      achievement: sampleAchievement,
      userAchievementId: 'uach_1',
    });

    const insertCall = getDb().callsFor('insert', userAchievements)[0];
    expect(insertCall?.hasOnConflictDoNothing).toBe(true);
    expect(insertCall?.values).toMatchObject({
      projectId: 'prj_1',
      userId: 'usr_1',
      achievementId: 'ach_1',
      eventId: 'evt_1',
      ruleExecutionId: 'rex_1',
      metadata: { matchId: 'm_9' },
    });

    const expectedData = {
      achievementId: 'ach_1',
      achievementKey: 'first_win',
      achievementName: 'First Win',
      iconUrl: 'https://example.com/badge.png',
    };
    expect(mockCreateNotificationIntent).toHaveBeenCalledWith(getDb().tx, {
      projectId: 'prj_1',
      userId: 'usr_1',
      type: 'achievement_unlocked',
      data: expectedData,
      sourceType: 'achievement_unlocked',
      sourceId: 'uach_1',
    });
    expect(mockCreateWebhookDelivery).toHaveBeenCalledWith(getDb().tx, {
      projectId: 'prj_1',
      eventId: 'uach_1',
      eventType: 'achievement.unlocked',
      userId: 'usr_1',
      data: expectedData,
    });
  });

  it('returns duplicate: true without notification or webhook if already granted', async () => {
    getDb().queue('select', achievements, [sampleAchievement]);
    getDb().queue('insert', userAchievements, []);

    const res = await grantAchievement(getDb().tx, {
      projectId: 'prj_1',
      userId: 'usr_1',
      achievementKey: 'first_win',
    });

    expect(res).toEqual({ duplicate: true, achievement: sampleAchievement });
    expect(mockCreateNotificationIntent).not.toHaveBeenCalled();
    expect(mockCreateWebhookDelivery).not.toHaveBeenCalled();
  });

  it('throws when achievement key does not exist', async () => {
    getDb().queue('select', achievements, []);

    await expect(
      grantAchievement(getDb().tx, {
        projectId: 'prj_1',
        userId: 'usr_1',
        achievementKey: 'unknown_badge',
      })
    ).rejects.toThrow('Achievement key "unknown_badge" not found in project prj_1');

    expect(getDb().callsFor('insert', userAchievements)).toHaveLength(0);
  });

  it('throws when achievement is disabled', async () => {
    getDb().queue('select', achievements, [{ ...sampleAchievement, enabled: false }]);

    await expect(
      grantAchievement(getDb().tx, {
        projectId: 'prj_1',
        userId: 'usr_1',
        achievementKey: 'first_win',
      })
    ).rejects.toThrow('Achievement "first_win" is currently disabled in project prj_1');

    expect(getDb().callsFor('insert', userAchievements)).toHaveLength(0);
  });
});
