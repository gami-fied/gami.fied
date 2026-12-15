import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Currency } from '@gami/database';

const { mockDb, mockCreateNotificationIntent } = vi.hoisted(() => ({
  mockDb: { instance: null as any },
  mockCreateNotificationIntent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@gami/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/database')>();
  const { MockDb } = await import('./mock-db.js');
  mockDb.instance = new MockDb();
  return {
    ...actual,
    db: mockDb.instance.db,
  };
});

vi.mock('@gami/notifications', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/notifications')>();
  return {
    ...actual,
    createNotificationIntent: mockCreateNotificationIntent,
  };
});

import { currencies, walletEntries, walletLots } from '@gami/database';
import {
  CurrencyUnavailableError,
  InsufficientBalanceError,
  creditWallet,
  expireLots,
  findCurrency,
  spendWallet,
  walletBalance,
  walletBalances,
  warnExpiringLots,
} from '../wallet.js';
import type { MockDb } from './mock-db.js';

function getDb(): MockDb {
  return mockDb.instance;
}

const baseCurrency: Currency = {
  id: 'cur_1',
  projectId: 'prj_1',
  key: 'gems',
  name: 'Gems',
  symbol: '💎',
  expiresAfterDays: null,
  enabled: true,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

describe('wallet', () => {
  afterEach(() => {
    getDb().reset();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  describe('findCurrency', () => {
    it('returns an enabled currency', async () => {
      getDb().queue('select', currencies, [baseCurrency]);
      const result = await findCurrency(getDb().tx, 'prj_1', 'gems');
      expect(result).toEqual(baseCurrency);
    });

    it('throws CurrencyUnavailableError when currency is missing', async () => {
      getDb().queue('select', currencies, []);
      await expect(findCurrency(getDb().tx, 'prj_1', 'missing')).rejects.toThrowError(
        new CurrencyUnavailableError('missing')
      );
    });

    it('throws CurrencyUnavailableError when currency is disabled', async () => {
      getDb().queue('select', currencies, [{ ...baseCurrency, enabled: false }]);
      await expect(findCurrency(getDb().tx, 'prj_1', 'gems')).rejects.toThrowError(CurrencyUnavailableError);
    });
  });

  describe('creditWallet', () => {
    it('rejects zero, negative, and non-integer amounts', async () => {
      for (const bad of [0, -10, 1.5, Number.NaN]) {
        await expect(
          creditWallet(getDb().tx, baseCurrency, {
            projectId: 'prj_1',
            userId: 'usr_1',
            amount: bad,
            reason: 'Bonus',
          })
        ).rejects.toThrow('A credit must be a whole number above 0');
      }
      expect(getDb().calls).toHaveLength(0);
    });

    it('inserts an entry and non-expiring lot when expiresAfterDays is null', async () => {
      getDb().queue('insert', walletEntries, [{ id: 'wle_1' }]);
      const res = await creditWallet(
        getDb().tx,
        baseCurrency,
        {
          projectId: 'prj_1',
          userId: 'usr_1',
          amount: 100,
          reason: 'Quest reward',
          metadata: { source: 'quest' },
          idempotencyKey: 'idem_1',
        },
        new Date('2026-05-01T12:00:00.000Z')
      );

      expect(res).toEqual({ duplicate: false, entryId: 'wle_1' });
      const entryInsert = getDb().callsFor('insert', walletEntries)[0];
      expect(entryInsert?.hasOnConflictDoNothing).toBe(true);
      expect(entryInsert?.values).toMatchObject({
        projectId: 'prj_1',
        userId: 'usr_1',
        currencyId: 'cur_1',
        amount: 100,
        kind: 'earn',
        reason: 'Quest reward',
        metadata: { source: 'quest' },
        idempotencyKey: 'idem_1',
      });

      const lotInsert = getDb().callsFor('insert', walletLots)[0];
      expect(lotInsert?.values).toMatchObject({
        projectId: 'prj_1',
        userId: 'usr_1',
        currencyId: 'cur_1',
        amount: 100,
        remaining: 100,
        expiresAt: null,
      });
    });

    it('computes expiresAt from currency.expiresAfterDays and provided now', async () => {
      getDb().queue('insert', walletEntries, [{ id: 'wle_2' }]);
      const now = new Date('2026-05-01T00:00:00.000Z');
      await creditWallet(
        getDb().tx,
        { ...baseCurrency, expiresAfterDays: 30 },
        { projectId: 'prj_1', userId: 'usr_1', amount: 50, reason: 'Promo', kind: 'adjust' },
        now
      );

      const lotInsert = getDb().callsFor('insert', walletLots)[0];
      expect(lotInsert?.values).toMatchObject({
        expiresAt: new Date(now.getTime() + 30 * 86_400_000),
      });
    });

    it('returns duplicate: true and skips lot insert on idempotency conflict', async () => {
      getDb().queue('insert', walletEntries, []);
      const res = await creditWallet(getDb().tx, baseCurrency, {
        projectId: 'prj_1',
        userId: 'usr_1',
        amount: 25,
        reason: 'Repeat',
        idempotencyKey: 'dup_key',
      });

      expect(res).toEqual({ duplicate: true });
      expect(getDb().callsFor('insert', walletLots)).toHaveLength(0);
    });
  });

  describe('spendWallet', () => {
    it('rejects non-positive or fractional spend amounts', async () => {
      for (const bad of [0, -1, 2.25]) {
        await expect(
          spendWallet(getDb().tx, baseCurrency, {
            projectId: 'prj_1',
            userId: 'usr_1',
            amount: bad,
            reason: 'Purchase',
          })
        ).rejects.toThrow('An amount to spend must be a whole number above 0');
      }
      expect(getDb().calls).toHaveLength(0);
    });

    it('returns duplicate: true and skips lot queries on idempotency conflict', async () => {
      getDb().queue('insert', walletEntries, []);
      const res = await spendWallet(getDb().tx, baseCurrency, {
        projectId: 'prj_1',
        userId: 'usr_1',
        amount: 40,
        reason: 'Item',
        idempotencyKey: 'spend_dup',
      });

      expect(res).toEqual({ duplicate: true });
      expect(getDb().callsFor('select', walletLots)).toHaveLength(0);
      expect(getDb().callsFor('update', walletLots)).toHaveLength(0);
    });

    it('consumes multiple lots in FIFO order and stops once satisfied', async () => {
      getDb().queue('insert', walletEntries, [{ id: 'wle_spend_1' }]);
      getDb().queue('select', walletLots, [
        { id: 'lot_soonest', remaining: 30 },
        { id: 'lot_second', remaining: 50 },
        { id: 'lot_third', remaining: 40 },
      ]);

      const res = await spendWallet(getDb().tx, baseCurrency, {
        projectId: 'prj_1',
        userId: 'usr_1',
        amount: 60,
        reason: 'Skin purchase',
      });

      expect(res).toEqual({ duplicate: false, entryId: 'wle_spend_1' });

      const entryInsert = getDb().callsFor('insert', walletEntries)[0];
      expect(entryInsert?.values).toMatchObject({ amount: -60, kind: 'spend' });

      const lotSelect = getDb().callsFor('select', walletLots)[0];
      expect(lotSelect?.forMode).toBe('update');

      const updates = getDb().callsFor('update', walletLots);
      expect(updates).toHaveLength(2);
      expect(updates[0]?.set).toEqual({ remaining: 0 });
      expect(updates[1]?.set).toEqual({ remaining: 20 });
    });

    it('throws InsufficientBalanceError without updating lots when balance is too low', async () => {
      getDb().queue('insert', walletEntries, [{ id: 'wle_spend_fail' }]);
      getDb().queue('select', walletLots, [
        { id: 'lot_1', remaining: 15 },
        { id: 'lot_2', remaining: 20 },
      ]);

      await expect(
        spendWallet(getDb().tx, baseCurrency, {
          projectId: 'prj_1',
          userId: 'usr_1',
          amount: 50,
          reason: 'Expensive item',
        })
      ).rejects.toThrowError(new InsufficientBalanceError(35, 50));

      expect(getDb().callsFor('update', walletLots)).toHaveLength(0);
    });
  });

  describe('walletBalance & walletBalances', () => {
    it('converts bigint or numeric string totals and defaults empty results to 0', async () => {
      getDb().queue('select', walletLots, [{ total: '250' }]);
      await expect(walletBalance(getDb().tx, 'prj_1', 'usr_1', 'cur_1')).resolves.toBe(250);

      getDb().queue('select', walletLots, [{ total: 42n }]);
      await expect(walletBalance(getDb().tx, 'prj_1', 'usr_1', 'cur_1')).resolves.toBe(42);

      getDb().queue('select', walletLots, []);
      await expect(walletBalance(getDb().tx, 'prj_1', 'usr_1', 'cur_1')).resolves.toBe(0);
    });

    it('returns a Map of currency balances and an empty Map when there are none', async () => {
      getDb().queue('select', walletLots, [
        { currencyId: 'cur_gems', total: '120' },
        { currencyId: 'cur_coins', total: 35n },
      ]);
      const balances = await walletBalances(getDb().tx, 'prj_1', 'usr_1');
      expect(balances).toEqual(
        new Map([
          ['cur_gems', 120],
          ['cur_coins', 35],
        ])
      );

      getDb().queue('select', walletLots, []);
      const empty = await walletBalances(getDb().tx, 'prj_1', 'usr_1');
      expect(empty.size).toBe(0);
    });
  });

  describe('expireLots', () => {
    it('zeroes stale lots and records negative expire ledger entries', async () => {
      getDb().queue('select', walletLots, [
        { id: 'lot_a', projectId: 'prj_1', userId: 'usr_1', currencyId: 'cur_1', remaining: 25 },
        { id: 'lot_b', projectId: 'prj_1', userId: 'usr_2', currencyId: 'cur_1', remaining: 80 },
      ]);

      const count = await expireLots(getDb().tx, new Date('2026-06-01T00:00:00.000Z'), 250);
      expect(count).toBe(2);

      const selectCall = getDb().callsFor('select', walletLots)[0];
      expect(selectCall?.limit).toBe(250);
      expect(selectCall?.forMode).toBe('update');
      expect(selectCall?.forOpts).toEqual({ skipLocked: true });

      const updates = getDb().callsFor('update', walletLots);
      expect(updates).toHaveLength(2);
      expect(updates.map((u) => u.set)).toEqual([{ remaining: 0 }, { remaining: 0 }]);

      const entries = getDb().callsFor('insert', walletEntries);
      expect(entries).toHaveLength(2);
      expect(entries[0]?.values).toMatchObject({
        amount: -25,
        kind: 'expire',
        reason: 'Points expired',
        metadata: { lotId: 'lot_a' },
      });
      expect(entries[1]?.values).toMatchObject({
        amount: -80,
        kind: 'expire',
        metadata: { lotId: 'lot_b' },
      });
    });

    it('returns 0 when no stale lots exist', async () => {
      getDb().queue('select', walletLots, []);
      await expect(expireLots(getDb().tx)).resolves.toBe(0);
      expect(getDb().callsFor('update', walletLots)).toHaveLength(0);
    });
  });

  describe('warnExpiringLots', () => {
    it('groups lots per user and currency, picks earliest expiry, and paginates across batches', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'));

      // Batch 1: exactly 1000 rows -> triggers a second batch read.
      // 999 rows for user_1:cur_1 (1 remaining each) + 1 row for user_2:cur_1 (50 remaining)
      const batch1 = [
        ...Array.from({ length: 999 }, (_, i) => ({
          lot: {
            id: `lot_b1_${String(i).padStart(4, '0')}`,
            projectId: 'prj_1',
            userId: 'usr_1',
            currencyId: 'cur_1',
            remaining: 1,
            expiresAt: new Date(Date.UTC(2026, 5, 2, 0, i === 5 ? 0 : 30)),
          },
          currencyKey: 'gems',
          currencyName: 'Gems',
        })),
        {
          lot: {
            id: 'lot_b1_u2',
            projectId: 'prj_1',
            userId: 'usr_2',
            currencyId: 'cur_1',
            remaining: 50,
            expiresAt: new Date('2026-06-03T00:00:00.000Z'),
          },
          currencyKey: 'gems',
          currencyName: 'Gems',
        },
      ];

      // Batch 2: < 1000 rows -> stops pagination after this batch.
      const batch2 = [
        {
          lot: {
            id: 'lot_b2_z',
            projectId: 'prj_1',
            userId: 'usr_3',
            currencyId: 'cur_2',
            remaining: 30,
            expiresAt: new Date('2026-06-02T12:00:00.000Z'),
          },
          currencyKey: 'coins',
          currencyName: 'Coins',
        },
        {
          lot: {
            id: 'lot_b2_a',
            projectId: 'prj_1',
            userId: 'usr_3',
            currencyId: 'cur_2',
            remaining: 20,
            expiresAt: new Date('2026-06-02T06:00:00.000Z'),
          },
          currencyKey: 'coins',
          currencyName: 'Coins',
        },
      ];

      getDb().queue('select', walletLots, batch1, batch2);

      const totalWarned = await warnExpiringLots(3);
      expect(totalWarned).toBe(3); // 2 groups in batch 1 + 1 group in batch 2
      expect(getDb().transactionCount).toBe(2);

      expect(mockCreateNotificationIntent).toHaveBeenCalledTimes(3);
      expect(mockCreateNotificationIntent).toHaveBeenNthCalledWith(
        1,
        getDb().tx,
        expect.objectContaining({
          userId: 'usr_1',
          type: 'points_expiring',
          sourceType: 'points_expiring',
          sourceId: 'lot_b1_0000',
          data: {
            currency: 'gems',
            currencyName: 'Gems',
            amount: 999,
            expiresAt: '2026-06-02T00:00:00.000Z',
          },
        })
      );
      expect(mockCreateNotificationIntent).toHaveBeenNthCalledWith(
        3,
        getDb().tx,
        expect.objectContaining({
          userId: 'usr_3',
          sourceId: 'lot_b2_a',
          data: {
            currency: 'coins',
            currencyName: 'Coins',
            amount: 50,
            expiresAt: '2026-06-02T06:00:00.000Z',
          },
        })
      );
      expect(getDb().callsFor('update', walletLots)).toHaveLength(3);
    });

    it('returns 0 and emits no notifications when no lots are due', async () => {
      getDb().queue('select', walletLots, []);
      const total = await warnExpiringLots();
      expect(total).toBe(0);
      expect(getDb().transactionCount).toBe(1);
      expect(mockCreateNotificationIntent).not.toHaveBeenCalled();
    });
  });
});
