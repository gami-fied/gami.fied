import { afterEach, describe, expect, it, vi } from 'vitest';
import type { XpLedger } from '@gami/database';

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

import { levels, userXpBalances, xpLedger } from '@gami/database';
import { InsufficientXpError, awardXp } from '../award-xp.js';
import type { MockDb } from './mock-db.js';

function getDb(): MockDb {
  return mockDb.instance;
}

const sampleEntry: XpLedger = {
  id: 'xpl_1',
  projectId: 'prj_1',
  userId: 'usr_1',
  eventId: 'evt_1',
  ruleId: 'rul_1',
  ruleExecutionId: 'rex_1',
  actionIndex: 0,
  idempotencyKey: null,
  amount: 50,
  reason: 'Completed lesson',
  metadata: {},
  createdAt: new Date('2026-05-01T00:00:00.000Z'),
};

describe('awardXp', () => {
  afterEach(() => {
    getDb().reset();
    vi.clearAllMocks();
  });

  it('inserts ledger, updates balance, emits notification and webhook, and returns result', async () => {
    getDb().queue('insert', xpLedger, [sampleEntry]);
    getDb().queue('insert', userXpBalances, [{ totalXp: 150 }]);
    getDb().queue('select', levels, []);

    const result = await awardXp(getDb().tx, {
      projectId: 'prj_1',
      userId: 'usr_1',
      amount: 50,
      reason: 'Completed lesson',
      eventId: 'evt_1',
      ruleId: 'rul_1',
      ruleExecutionId: 'rex_1',
      webhookData: { ruleName: 'Lesson Rule' },
    });

    expect(result).toEqual({
      duplicate: false,
      entry: sampleEntry,
      previousXp: 100,
      newXp: 150,
      levelsCrossed: [],
    });

    expect(mockCreateNotificationIntent).toHaveBeenCalledTimes(1);
    expect(mockCreateNotificationIntent).toHaveBeenCalledWith(getDb().tx, {
      projectId: 'prj_1',
      userId: 'usr_1',
      type: 'xp_awarded',
      data: { amount: 50, reason: 'Completed lesson' },
      sourceType: 'xp_awarded',
      sourceId: 'xpl_1',
    });

    expect(mockCreateWebhookDelivery).toHaveBeenCalledTimes(1);
    expect(mockCreateWebhookDelivery).toHaveBeenCalledWith(getDb().tx, {
      projectId: 'prj_1',
      eventId: 'xpl_1',
      eventType: 'xp.awarded',
      userId: 'usr_1',
      data: {
        amount: 50,
        newBalance: 150,
        reason: 'Completed lesson',
        ruleName: 'Lesson Rule',
      },
    });
  });

  it('returns duplicate: true and performs no side effects on idempotency conflict', async () => {
    getDb().queue('insert', xpLedger, []);

    const result = await awardXp(getDb().tx, {
      projectId: 'prj_1',
      userId: 'usr_1',
      amount: 50,
      reason: 'Retry',
      idempotencyKey: 'idem_xp_1',
    });

    expect(result).toEqual({ duplicate: true });
    expect(getDb().callsFor('insert', userXpBalances)).toHaveLength(0);
    expect(mockCreateNotificationIntent).not.toHaveBeenCalled();
    expect(mockCreateWebhookDelivery).not.toHaveBeenCalled();
  });

  it('allows negative XP deductions when balance remains non-negative', async () => {
    getDb().queue('insert', xpLedger, [{ ...sampleEntry, amount: -40 }]);
    getDb().queue('insert', userXpBalances, [{ totalXp: 60 }]);
    getDb().queue('select', levels, []);

    const result = await awardXp(getDb().tx, {
      projectId: 'prj_1',
      userId: 'usr_1',
      amount: -40,
      reason: 'Manual adjustment',
    });

    expect(result).toMatchObject({
      duplicate: false,
      previousXp: 100,
      newXp: 60,
      levelsCrossed: [],
    });
  });

  it('throws InsufficientXpError and skips notifications/webhooks when balance would go negative', async () => {
    getDb().queue('insert', xpLedger, [{ ...sampleEntry, amount: -50 }]);
    getDb().queue('insert', userXpBalances, [{ totalXp: -30 }]);

    await expect(
      awardXp(getDb().tx, {
        projectId: 'prj_1',
        userId: 'usr_1',
        amount: -50,
        reason: 'Penalty',
      })
    ).rejects.toThrowError(new InsufficientXpError(20, -50));

    expect(mockCreateNotificationIntent).not.toHaveBeenCalled();
    expect(mockCreateWebhookDelivery).not.toHaveBeenCalled();
  });

  it('announces each active crossed level with notification and webhook', async () => {
    getDb().queue('insert', xpLedger, [{ ...sampleEntry, amount: 220 }]);
    getDb().queue('insert', userXpBalances, [{ totalXp: 270 }]);
    getDb().queue('select', levels, [
      { id: 'lvl_1', projectId: 'prj_1', level: 1, name: 'Rookie', requiredXp: 0, enabled: true },
      { id: 'lvl_2', projectId: 'prj_1', level: 2, name: 'Adept', requiredXp: 100, enabled: true },
      { id: 'lvl_3', projectId: 'prj_1', level: 3, name: 'Master', requiredXp: 250, enabled: true },
      { id: 'lvl_4', projectId: 'prj_1', level: 4, name: 'Disabled', requiredXp: 260, enabled: false },
    ]);

    const result = await awardXp(getDb().tx, {
      projectId: 'prj_1',
      userId: 'usr_1',
      amount: 220,
      reason: 'Big quest',
    });

    expect(result).toMatchObject({
      duplicate: false,
      previousXp: 50,
      newXp: 270,
      levelsCrossed: [2, 3],
    });

    // 1 xp_awarded + 2 level_up notifications & webhooks
    expect(mockCreateNotificationIntent).toHaveBeenCalledTimes(3);
    expect(mockCreateNotificationIntent).toHaveBeenNthCalledWith(2, getDb().tx, {
      projectId: 'prj_1',
      userId: 'usr_1',
      type: 'level_up',
      data: { previousLevel: 1, newLevel: 2, levelName: 'Adept' },
      sourceType: 'level_up',
      sourceId: 'prj_1:usr_1:2',
    });
    expect(mockCreateNotificationIntent).toHaveBeenNthCalledWith(3, getDb().tx, {
      projectId: 'prj_1',
      userId: 'usr_1',
      type: 'level_up',
      data: { previousLevel: 2, newLevel: 3, levelName: 'Master' },
      sourceType: 'level_up',
      sourceId: 'prj_1:usr_1:3',
    });

    expect(mockCreateWebhookDelivery).toHaveBeenCalledTimes(3);
    expect(mockCreateWebhookDelivery).toHaveBeenNthCalledWith(2, getDb().tx, {
      projectId: 'prj_1',
      eventId: 'prj_1:usr_1:2',
      eventType: 'level.up',
      userId: 'usr_1',
      data: { previousLevel: 1, newLevel: 2, levelName: 'Adept', xp: 270 },
    });
    expect(mockCreateWebhookDelivery).toHaveBeenNthCalledWith(3, getDb().tx, {
      projectId: 'prj_1',
      eventId: 'prj_1:usr_1:3',
      eventType: 'level.up',
      userId: 'usr_1',
      data: { previousLevel: 3 - 1, newLevel: 3, levelName: 'Master', xp: 270 },
    });
  });
});
