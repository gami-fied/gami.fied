import { afterEach, describe, expect, it, vi } from 'vitest';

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
  return { ...actual, createNotificationIntent: mockCreateNotificationIntent };
});

vi.mock('@gami/webhooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/webhooks')>();
  return { ...actual, createWebhookDelivery: mockCreateWebhookDelivery };
});

import {
  achievements,
  cosmetics,
  currencies,
  levels,
  userAchievements,
  userCosmetics,
  userXpBalances,
  walletEntries,
  xpLedger,
} from '@gami/database';
import { CurrencyUnavailableError } from '../wallet.js';
import { checkPrizes, describePrize, describePrizes, grantPrizes } from '../prizes.js';
import type { MockDb } from './mock-db.js';

function getDb(): MockDb {
  return mockDb.instance;
}

describe('prizes', () => {
  afterEach(() => {
    getDb().reset();
    vi.clearAllMocks();
  });

  describe('describePrize & describePrizes', () => {
    it('formats each prize type and empty lists', () => {
      expect(describePrize({ type: 'xp', amount: 50 })).toBe('50 XP');
      expect(describePrize({ type: 'currency', currency: 'gems', amount: 20 })).toBe('20 gems');
      expect(describePrize({ type: 'achievement', achievement: 'starter' })).toBe('the starter badge');
      expect(describePrize({ type: 'cosmetic', cosmetic: 'gold_frame' })).toBe('the gold_frame cosmetic');

      expect(describePrizes([])).toBe('nothing');
      expect(
        describePrizes([
          { type: 'xp', amount: 100 },
          { type: 'currency', currency: 'coins', amount: 10 },
        ])
      ).toBe('100 XP, 10 coins');
    });
  });

  describe('grantPrizes', () => {
    it('grants xp, currency, achievement, and cosmetic prizes with deterministic idempotency keys', async () => {
      getDb().queue('insert', xpLedger, [{ id: 'xpl_1' }]);
      getDb().queue('insert', userXpBalances, [{ totalXp: 100 }]);
      getDb().queue('select', levels, []);

      getDb().queue('select', currencies, [
        { id: 'cur_gems', projectId: 'prj_1', key: 'gems', name: 'Gems', enabled: true, expiresAfterDays: null },
      ]);
      getDb().queue('insert', walletEntries, [{ id: 'wle_1' }]);

      getDb().queue('select', achievements, [
        { id: 'ach_1', projectId: 'prj_1', key: 'hero', name: 'Hero', iconUrl: null, enabled: true },
      ]);
      getDb().queue('insert', userAchievements, [{ id: 'uach_1' }]);

      getDb().queue('select', cosmetics, [{ id: 'cos_1', enabled: true }]);

      await grantPrizes(getDb().tx, {
        projectId: 'prj_1',
        userId: 'usr_1',
        reason: 'Mystery box: Daily chest',
        source: 'box:open_42',
        metadata: { boxKey: 'daily' },
        prizes: [
          { type: 'xp', amount: 100 },
          { type: 'currency', currency: 'gems', amount: 25 },
          { type: 'achievement', achievement: 'hero' },
          { type: 'cosmetic', cosmetic: 'gold_frame' },
        ],
      });

      const xpInsert = getDb().callsFor('insert', xpLedger)[0];
      expect(xpInsert?.values).toMatchObject({
        idempotencyKey: 'prize:box:open_42:0',
        metadata: { boxKey: 'daily', source: 'box:open_42' },
      });

      const walletInsert = getDb().callsFor('insert', walletEntries)[0];
      expect(walletInsert?.values).toMatchObject({
        idempotencyKey: 'prize:box:open_42:1',
        kind: 'earn',
        metadata: { boxKey: 'daily', source: 'box:open_42' },
      });

      const cosmeticInsert = getDb().callsFor('insert', userCosmetics)[0];
      expect(cosmeticInsert?.hasOnConflictDoNothing).toBe(true);
      expect(cosmeticInsert?.values).toMatchObject({
        projectId: 'prj_1',
        userId: 'usr_1',
        cosmeticId: 'cos_1',
        source: 'prize',
      });
    });

    it('throws when a cosmetic prize is missing or disabled', async () => {
      getDb().queue('select', cosmetics, [{ id: 'cos_1', enabled: false }]);

      await expect(
        grantPrizes(getDb().tx, {
          projectId: 'prj_1',
          userId: 'usr_1',
          reason: 'Season pass',
          source: 'pass:1',
          prizes: [{ type: 'cosmetic', cosmetic: 'locked_skin' }],
        })
      ).rejects.toThrow('Cosmetic "locked_skin" does not exist or is turned off');

      expect(getDb().callsFor('insert', userCosmetics)).toHaveLength(0);
    });

    it('throws CurrencyUnavailableError when a currency prize is disabled', async () => {
      getDb().queue('select', currencies, [{ id: 'cur_1', key: 'coins', enabled: false }]);

      await expect(
        grantPrizes(getDb().tx, {
          projectId: 'prj_1',
          userId: 'usr_1',
          reason: 'Pass',
          source: 'pass:2',
          prizes: [{ type: 'currency', currency: 'coins', amount: 10 }],
        })
      ).rejects.toThrowError(CurrencyUnavailableError);
    });
  });

  describe('checkPrizes', () => {
    it('returns no errors when only xp prizes are given without querying DB', async () => {
      const issues = await checkPrizes(getDb().tx, 'prj_1', [{ type: 'xp', amount: 50 }]);
      expect(issues).toEqual([]);
      expect(getDb().calls).toHaveLength(0);
    });

    it('returns no errors when all referenced currencies, achievements, and cosmetics exist', async () => {
      getDb().queue('select', currencies, [{ key: 'gems' }]);
      getDb().queue('select', achievements, [{ key: 'starter' }]);
      getDb().queue('select', cosmetics, [{ key: 'aura' }]);

      const issues = await checkPrizes(getDb().tx, 'prj_1', [
        { type: 'currency', currency: 'gems', amount: 10 },
        { type: 'achievement', achievement: 'starter' },
        { type: 'cosmetic', cosmetic: 'aura' },
      ]);
      expect(issues).toEqual([]);
    });

    it('reports missing keys once per unique missing item', async () => {
      getDb().queue('select', currencies, [{ key: 'gems' }]);
      getDb().queue('select', achievements, []);
      getDb().queue('select', cosmetics, []);

      const issues = await checkPrizes(getDb().tx, 'prj_1', [
        { type: 'currency', currency: 'gems', amount: 10 },
        { type: 'currency', currency: 'missing_cur', amount: 5 },
        { type: 'currency', currency: 'missing_cur', amount: 15 },
        { type: 'achievement', achievement: 'missing_ach' },
        { type: 'cosmetic', cosmetic: 'missing_cos' },
      ]);

      expect(issues).toEqual([
        'There is no currency "missing_cur"',
        'There is no achievement "missing_ach"',
        'There is no cosmetic "missing_cos"',
      ]);
    });
  });
});
