import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Journey } from '@gami/database';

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
  challenges,
  journeyCompletions,
  journeys,
  levels,
  userChallengeProgress,
  userXpBalances,
  xpLedger,
} from '@gami/database';
import { completeFinishedJourneys, journeyStates, lockedChallengeIds } from '../journeys.js';
import type { MockDb } from './mock-db.js';

function getDb(): MockDb {
  return mockDb.instance;
}

const makeJourney = (overrides: Partial<Journey> = {}): Journey => ({
  id: 'jrn_1',
  projectId: 'prj_1',
  key: 'onboarding',
  name: 'Onboarding',
  description: 'Get started',
  steps: ['step_1', 'step_2', 'step_3'],
  rewards: [{ type: 'xp', amount: 150 }],
  enabled: true,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  ...overrides,
});

describe('journeys', () => {
  afterEach(() => {
    getDb().reset();
    vi.clearAllMocks();
  });

  describe('journeyStates & lockedChallengeIds', () => {
    it('returns [] when no enabled journeys exist', async () => {
      getDb().queue('select', journeys, []);
      await expect(journeyStates('prj_1', 'usr_1')).resolves.toEqual([]);
    });

    it('returns empty steps and completed=false when journeys have no steps', async () => {
      const emptyJourney = makeJourney({ steps: [] });
      getDb().queue('select', journeys, [emptyJourney]);

      const states = await journeyStates('prj_1', 'usr_1');
      expect(states).toEqual([{ journey: emptyJourney, steps: [], completed: false }]);
      expect(getDb().callsFor('select', challenges)).toHaveLength(0);
    });

    it('locks steps after the first incomplete step, skips missing challenges, and computes progress', async () => {
      const journey = makeJourney({ steps: ['step_1', 'missing_step', 'step_2', 'step_3'] });
      getDb().queue('select', journeys, [journey]);
      getDb().queue('select', challenges, [
        { id: 'ch_1', key: 'step_1', name: 'Step 1', description: null, target: 3 },
        { id: 'ch_2', key: 'step_2', name: 'Step 2', description: 'Do 5', target: 5 },
        { id: 'ch_3', key: 'step_3', name: 'Step 3', description: null, target: 1 },
      ]);
      getDb().queue('select', userChallengeProgress, [
        { challengeId: 'ch_1', progress: 2, completed: true },
        { challengeId: 'ch_2', progress: 2, completed: false },
      ]);

      const states = await journeyStates('prj_1', 'usr_1');
      expect(states).toHaveLength(1);
      expect(states[0]?.completed).toBe(false);
      expect(states[0]?.steps).toEqual([
        {
          challengeId: 'ch_1',
          key: 'step_1',
          name: 'Step 1',
          description: null,
          target: 3,
          progress: 3,
          completed: true,
          locked: false,
        },
        {
          challengeId: 'ch_2',
          key: 'step_2',
          name: 'Step 2',
          description: 'Do 5',
          target: 5,
          progress: 2,
          completed: false,
          locked: false,
        },
        {
          challengeId: 'ch_3',
          key: 'step_3',
          name: 'Step 3',
          description: null,
          target: 1,
          progress: 0,
          completed: false,
          locked: true,
        },
      ]);

      // Queue same data to test lockedChallengeIds
      getDb().queue('select', journeys, [journey]);
      getDb().queue('select', challenges, [
        { id: 'ch_1', key: 'step_1', name: 'Step 1', description: null, target: 3 },
        { id: 'ch_2', key: 'step_2', name: 'Step 2', description: 'Do 5', target: 5 },
        { id: 'ch_3', key: 'step_3', name: 'Step 3', description: null, target: 1 },
      ]);
      getDb().queue('select', userChallengeProgress, [
        { challengeId: 'ch_1', progress: 3, completed: true },
        { challengeId: 'ch_2', progress: 2, completed: false },
      ]);
      const locked = await lockedChallengeIds('prj_1', 'usr_1');
      expect(locked).toEqual(new Set(['ch_3']));
    });
  });

  describe('completeFinishedJourneys', () => {
    it('pays finished journeys once, emits notification & webhook, and skips already completed or unfinished ones', async () => {
      const doneWithPrizes = makeJourney({
        id: 'jrn_done',
        key: 'done_key',
        name: 'Starter',
        steps: ['s1'],
        rewards: [{ type: 'xp', amount: 150 }],
      });
      const alreadyPaid = makeJourney({
        id: 'jrn_paid',
        key: 'paid_key',
        name: 'Already Paid',
        steps: ['s1'],
        rewards: [{ type: 'xp', amount: 50 }],
      });
      const doneNoPrizes = makeJourney({
        id: 'jrn_empty_prize',
        key: 'no_prize_key',
        name: 'No Prize',
        steps: ['s1'],
        rewards: [],
      });
      const unfinished = makeJourney({
        id: 'jrn_todo',
        key: 'todo_key',
        name: 'Todo',
        steps: ['s2'],
      });

      getDb().queue('select', journeys, [doneWithPrizes, alreadyPaid, doneNoPrizes, unfinished]);
      getDb().queue('select', challenges, [
        { id: 'ch_s1', key: 's1', name: 'S1', description: null, target: 1 },
        { id: 'ch_s2', key: 's2', name: 'S2', description: null, target: 1 },
      ]);
      getDb().queue('select', userChallengeProgress, [
        { challengeId: 'ch_s1', progress: 1, completed: true },
        { challengeId: 'ch_s2', progress: 0, completed: false },
      ]);

      // Completion inserts: jrn_done -> inserted; jrn_paid -> conflict ([]); jrn_empty_prize -> inserted
      getDb().queue(
        'insert',
        journeyCompletions,
        [{ id: 'jcp_1' }],
        [],
        [{ id: 'jcp_2' }]
      );

      // grantPrizes for jrn_done (150 XP)
      getDb().queue('insert', xpLedger, [{ id: 'xpl_1' }]);
      getDb().queue('insert', userXpBalances, [{ totalXp: 150 }]);
      getDb().queue('select', levels, []);

      const paid = await completeFinishedJourneys('prj_1', 'usr_1');
      expect(paid).toBe(2);
      expect(getDb().transactionCount).toBe(3);

      // Notifications: 1 xp_awarded (from awardXp) + 1 prize_won (only for jrn_done, NOT jrn_empty_prize)
      expect(mockCreateNotificationIntent).toHaveBeenCalledTimes(2);
      expect(mockCreateNotificationIntent).toHaveBeenNthCalledWith(2, getDb().tx, {
        projectId: 'prj_1',
        userId: 'usr_1',
        type: 'prize_won',
        data: { title: 'Journey finished: Starter', prizes: '150 XP' },
        sourceType: 'journey_completed',
        sourceId: 'journey:jrn_done:usr_1',
      });

      // Webhooks: 1 xp.awarded + 2 journey.completed
      expect(mockCreateWebhookDelivery).toHaveBeenCalledTimes(3);
      expect(mockCreateWebhookDelivery).toHaveBeenCalledWith(getDb().tx, {
        projectId: 'prj_1',
        eventId: 'journey:jrn_done:usr_1',
        eventType: 'journey.completed',
        userId: 'usr_1',
        data: {
          journeyId: 'jrn_done',
          journeyKey: 'done_key',
          journeyName: 'Starter',
          prizes: [{ type: 'xp', amount: 150 }],
        },
      });
      expect(mockCreateWebhookDelivery).toHaveBeenCalledWith(getDb().tx, {
        projectId: 'prj_1',
        eventId: 'journey:jrn_empty_prize:usr_1',
        eventType: 'journey.completed',
        userId: 'usr_1',
        data: {
          journeyId: 'jrn_empty_prize',
          journeyKey: 'no_prize_key',
          journeyName: 'No Prize',
          prizes: [],
        },
      });
    });
  });
});
