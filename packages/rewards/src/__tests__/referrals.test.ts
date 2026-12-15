import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Referral } from '@gami/database';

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
  currencies,
  endUsers,
  levels,
  referralCodes,
  referralPrograms,
  referrals,
  userXpBalances,
  walletEntries,
  xpLedger,
} from '@gami/database';
import * as rewardsBarrel from '../index.js';
import {
  REFERRAL_CLAIM_WINDOW_DAYS,
  ReferralError,
  claimReferral,
  getReferralProgram,
  qualifyReferral,
  referralCodeFor,
} from '../referrals.js';
import type { MockDb } from './mock-db.js';

function getDb(): MockDb {
  return mockDb.instance;
}

const baseProgram = {
  id: 'rp_1',
  projectId: 'prj_1',
  enabled: true,
  qualifyingEvent: null as string | null,
  referrerXp: 200,
  refereeXp: 100,
  currencyKey: 'gems' as string | null,
  referrerCurrency: 50,
  maxRewardsPerReferrer: 5 as number | null,
};

const baseReferral: Referral = {
  id: 'ref_1',
  projectId: 'prj_1',
  referrerId: 'usr_referrer',
  refereeId: 'usr_referee',
  status: 'pending',
  qualifiedAt: null,
  createdAt: new Date('2026-05-01T00:00:00.000Z'),
};

describe('referrals & barrel exports', () => {
  afterEach(() => {
    getDb().reset();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('re-exports core helpers from index.ts', () => {
    expect(rewardsBarrel.awardXp).toBeTypeOf('function');
    expect(rewardsBarrel.grantAchievement).toBeTypeOf('function');
    expect(rewardsBarrel.creditWallet).toBeTypeOf('function');
    expect(rewardsBarrel.grantPrizes).toBeTypeOf('function');
    expect(rewardsBarrel.journeyStates).toBeTypeOf('function');
    expect(rewardsBarrel.claimReferral).toBe(claimReferral);
  });

  describe('referralCodeFor', () => {
    it('returns an existing code without inserting', async () => {
      getDb().queue('select', referralCodes, [{ code: 'EXIST234' }]);
      await expect(referralCodeFor('prj_1', 'usr_1')).resolves.toBe('EXIST234');
      expect(getDb().callsFor('insert', referralCodes)).toHaveLength(0);
    });

    it('generates an 8-character code without ambiguous 0/O/1/I characters', async () => {
      getDb().queue('select', referralCodes, []);
      getDb().queue('insert', referralCodes, (call) => [{ code: (call.values as { code: string }).code }]);

      const code = await referralCodeFor('prj_1', 'usr_1');
      expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    });

    it('returns the concurrent winner code when user insert conflicts', async () => {
      getDb().queue('select', referralCodes, [], [{ code: 'WINNR234' }]);
      getDb().queue('insert', referralCodes, []);

      await expect(referralCodeFor('prj_1', 'usr_1')).resolves.toBe('WINNR234');
    });

    it('retries on unique code collision and fails after 5 clashes', async () => {
      const uniqueErr = { code: '23505' };
      getDb().queue('select', referralCodes, []);
      getDb().queue(
        'insert',
        referralCodes,
        () => {
          throw uniqueErr;
        },
        [{ code: 'RETRY567' }]
      );
      await expect(referralCodeFor('prj_1', 'usr_1')).resolves.toBe('RETRY567');

      getDb().reset();
      getDb().queue('select', referralCodes, []);
      getDb().queue(
        'insert',
        referralCodes,
        () => {
          throw uniqueErr;
        },
        () => {
          throw uniqueErr;
        },
        () => {
          throw uniqueErr;
        },
        () => {
          throw uniqueErr;
        },
        () => {
          throw uniqueErr;
        }
      );
      await expect(referralCodeFor('prj_1', 'usr_1')).rejects.toThrow('Could not make a unique invite code');
    });

    it('rethrows non-unique-violation errors immediately', async () => {
      getDb().queue('select', referralCodes, []);
      getDb().queue('insert', referralCodes, () => {
        throw new Error('connection lost');
      });

      await expect(referralCodeFor('prj_1', 'usr_1')).rejects.toThrow('connection lost');
      expect(getDb().callsFor('insert', referralCodes)).toHaveLength(1);
    });
  });

  describe('getReferralProgram', () => {
    it('returns program or null', async () => {
      getDb().queue('select', referralPrograms, [baseProgram]);
      await expect(getReferralProgram('prj_1')).resolves.toEqual(baseProgram);

      getDb().queue('select', referralPrograms, []);
      await expect(getReferralProgram('prj_1')).resolves.toBeNull();
    });
  });

  describe('claimReferral', () => {
    it('validates program, code, self-referral, user presence, claim window, and duplicate claims', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'));

      // Missing / disabled program
      getDb().queue('select', referralPrograms, []);
      await expect(claimReferral('prj_1', 'usr_referee', 'abcd2345')).rejects.toMatchObject({
        code: 'NO_PROGRAM',
        status: 404,
      });

      // Invalid code
      getDb().queue('select', referralPrograms, [baseProgram]);
      getDb().queue('select', referralCodes, []);
      await expect(claimReferral('prj_1', 'usr_referee', ' abcd2345 ')).rejects.toMatchObject({
        code: 'INVALID_CODE',
        status: 404,
      });

      // Self referral
      getDb().queue('select', referralPrograms, [baseProgram]);
      getDb().queue('select', referralCodes, [{ userId: 'usr_referee' }]);
      await expect(claimReferral('prj_1', 'usr_referee', 'ABCD2345')).rejects.toMatchObject({
        code: 'SELF_REFERRAL',
        status: 409,
      });

      // User not found
      getDb().queue('select', referralPrograms, [baseProgram]);
      getDb().queue('select', referralCodes, [{ userId: 'usr_referrer' }]);
      getDb().queue('select', endUsers, []);
      await expect(claimReferral('prj_1', 'usr_referee', 'ABCD2345')).rejects.toMatchObject({
        code: 'USER_NOT_FOUND',
        status: 404,
      });

      // Outside 30-day window
      getDb().queue('select', referralPrograms, [baseProgram]);
      getDb().queue('select', referralCodes, [{ userId: 'usr_referrer' }]);
      getDb().queue('select', endUsers, [
        { createdAt: new Date(Date.now() - (REFERRAL_CLAIM_WINDOW_DAYS + 1) * 86_400_000) },
      ]);
      await expect(claimReferral('prj_1', 'usr_referee', 'ABCD2345')).rejects.toMatchObject({
        code: 'TOO_LATE',
      });

      // Already referred (conflict on insert)
      getDb().queue('select', referralPrograms, [baseProgram]);
      getDb().queue('select', referralCodes, [{ userId: 'usr_referrer' }]);
      getDb().queue('select', endUsers, [{ createdAt: new Date(Date.now() - 86_400_000) }]);
      getDb().queue('insert', referrals, []);
      await expect(claimReferral('prj_1', 'usr_referee', 'ABCD2345')).rejects.toBeInstanceOf(ReferralError);
    });

    it('leaves referral pending when qualifyingEvent is configured', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'));

      getDb().queue('select', referralPrograms, [{ ...baseProgram, qualifyingEvent: 'purchase.completed' }]);
      getDb().queue('select', referralCodes, [{ userId: 'usr_referrer' }]);
      getDb().queue('select', endUsers, [{ createdAt: new Date('2026-05-25T00:00:00.000Z') }]);
      getDb().queue('insert', referrals, [baseReferral]);

      const result = await claimReferral('prj_1', 'usr_referee', '  abcd2345 ');
      expect(result).toEqual(baseReferral);
      expect(getDb().transactionCount).toBe(0);
      expect(mockCreateWebhookDelivery).not.toHaveBeenCalled();
    });

    it('rewards both referrer and referee immediately when no qualifyingEvent is set', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'));

      const rewardedRow: Referral = { ...baseReferral, status: 'rewarded', qualifiedAt: new Date() };

      getDb().queue('select', referralPrograms, [baseProgram], [baseProgram]);
      getDb().queue('select', referralCodes, [{ userId: 'usr_referrer' }]);
      getDb().queue('select', endUsers, [{ createdAt: new Date('2026-05-25T00:00:00.000Z') }], [{ id: 'usr_referrer' }]);
      getDb().queue('insert', referrals, [baseReferral]);

      // Inside rewardReferral tx
      getDb().queue('select', referrals, [baseReferral], [{ total: 2 }]);
      getDb().queue('insert', xpLedger, [{ id: 'xpl_ref' }], [{ id: 'xpl_ree' }]);
      getDb().queue('insert', userXpBalances, [{ totalXp: 200 }], [{ totalXp: 100 }]);
      getDb().queue('select', levels, [], []);
      getDb().queue('select', currencies, [
        { id: 'cur_gems', projectId: 'prj_1', key: 'gems', name: 'Gems', enabled: true, expiresAfterDays: null },
      ]);
      getDb().queue('insert', walletEntries, [{ id: 'wle_ref' }]);
      getDb().queue('update', referrals, [rewardedRow]);

      const result = await claimReferral('prj_1', 'usr_referee', 'ABCD2345');
      expect(result).toEqual(rewardedRow);
      expect(getDb().transactionCount).toBe(1);

      const xpCalls = getDb().callsFor('insert', xpLedger);
      expect(xpCalls).toHaveLength(2);
      expect(xpCalls[0]?.values).toMatchObject({ userId: 'usr_referrer', amount: 200, idempotencyKey: 'referral:ref_1:referrer' });
      expect(xpCalls[1]?.values).toMatchObject({ userId: 'usr_referee', amount: 100, idempotencyKey: 'referral:ref_1:referee' });

      const walletInsert = getDb().callsFor('insert', walletEntries)[0];
      expect(walletInsert?.values).toMatchObject({
        userId: 'usr_referrer',
        amount: 50,
        idempotencyKey: 'referral:ref_1:currency',
      });

      expect(mockCreateWebhookDelivery).toHaveBeenCalledWith(getDb().tx, {
        projectId: 'prj_1',
        eventId: 'ref_1:completed',
        eventType: 'referral.completed',
        userId: 'usr_referrer',
        data: {
          referralId: 'ref_1',
          referrerId: 'usr_referrer',
          refereeId: 'usr_referee',
          rewarded: true,
        },
      });
    });
  });

  describe('qualifyReferral', () => {
    it('returns null when program is disabled, event does not match, or no pending referral exists', async () => {
      getDb().queue('select', referralPrograms, [{ ...baseProgram, qualifyingEvent: 'level.up' }]);
      await expect(qualifyReferral('prj_1', 'usr_referee', 'other.event')).resolves.toBeNull();

      getDb().queue('select', referralPrograms, [{ ...baseProgram, qualifyingEvent: 'level.up' }]);
      getDb().queue('select', referrals, []);
      await expect(qualifyReferral('prj_1', 'usr_referee', 'level.up')).resolves.toBeNull();
    });

    it('marks referral capped and rewards only the referee when referrer hit maxRewardsPerReferrer', async () => {
      const cappedRow: Referral = { ...baseReferral, status: 'capped', qualifiedAt: new Date('2026-06-01T00:00:00.000Z') };
      const cappedProgram = { ...baseProgram, qualifyingEvent: 'lesson.completed', maxRewardsPerReferrer: 3 };

      getDb().queue('select', referralPrograms, [cappedProgram], [cappedProgram]);
      getDb().queue('select', referrals, [{ id: 'ref_1' }], [baseReferral], [{ total: 3 }]);
      getDb().queue('select', endUsers, [{ id: 'usr_referrer' }]);
      getDb().queue('insert', xpLedger, [{ id: 'xpl_ree' }]);
      getDb().queue('insert', userXpBalances, [{ totalXp: 100 }]);
      getDb().queue('select', levels, []);
      getDb().queue('update', referrals, [cappedRow]);

      const result = await qualifyReferral('prj_1', 'usr_referee', 'lesson.completed');
      expect(result).toEqual(cappedRow);

      // Only referee received XP; no referrer XP or currency
      const xpCalls = getDb().callsFor('insert', xpLedger);
      expect(xpCalls).toHaveLength(1);
      expect(xpCalls[0]?.values).toMatchObject({ userId: 'usr_referee', amount: 100 });
      expect(getDb().callsFor('insert', walletEntries)).toHaveLength(0);

      expect(mockCreateWebhookDelivery).toHaveBeenCalledWith(getDb().tx, {
        projectId: 'prj_1',
        eventId: 'ref_1:completed',
        eventType: 'referral.completed',
        userId: 'usr_referrer',
        data: {
          referralId: 'ref_1',
          referrerId: 'usr_referrer',
          refereeId: 'usr_referee',
          rewarded: false,
        },
      });
    });
  });
});
