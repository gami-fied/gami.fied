import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  eventRow: null as {
    id: string;
    projectId: string;
    userId: string | null;
    type: string;
    payload: Record<string, unknown> | null;
    occurredAt: Date;
  } | null,
  rules: [] as Array<{
    id: string;
    projectId: string;
    name: string;
    trigger: string;
    conditions: unknown;
    actions: unknown;
    enabled: boolean;
  }>,
  organizationId: 'org_1' as string | null,
  features: {
    streaks: true,
    achievements: true,
    referrals: true,
    challenges: true,
    journeys: true,
    teams: true,
    boosts_limits: true,
    leagues: true,
    realtime: true,
  } as Record<string, boolean>,
  outboxPollerActive: false,
}));

const mocks = vi.hoisted(() => ({
  executeRuleForEvent: vi.fn(),
  processStreaksForEvent: vi.fn(),
  processAchievementCriteriaForEvent: vi.fn(),
  qualifyReferral: vi.fn(),
  processChallengesForEvent: vi.fn(),
  dispatchPendingChallengeRewards: vi.fn(),
  processSharedGoalsForEvent: vi.fn(),
  payGoalPrizes: vi.fn(),
  checkVelocity: vi.fn(),
  joinLeaguesForUser: vi.fn(),
  dispatchPendingNotifications: vi.fn(),
  publishRealtime: vi.fn(),
  featuresFor: vi.fn(),
}));

vi.mock('@gami/config', () => ({
  createLogger: () => {
    const logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      child: () => logger,
    };
    return logger;
  },
}));

vi.mock('@gami/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/database')>();
  const db = {
    select: (fields?: Record<string, unknown>) => ({
      from: (table: unknown) => ({
        where: () => {
          if (table === actual.events) {
            return Promise.resolve(state.eventRow ? [state.eventRow] : []);
          }
          if (table === actual.rules) {
            return {
              orderBy: () => Promise.resolve(state.rules),
            };
          }
          if (table === actual.projects || (fields && 'organizationId' in fields)) {
            return Promise.resolve(
              state.organizationId !== null ? [{ organizationId: state.organizationId }] : []
            );
          }
          return Promise.resolve([]);
        },
      }),
    }),
  };

  return {
    ...actual,
    db,
    featuresFor: mocks.featuresFor,
  };
});

vi.mock('../executor.js', () => ({
  executeRuleForEvent: mocks.executeRuleForEvent,
}));

vi.mock('../streak-processor.js', () => ({
  processStreaksForEvent: mocks.processStreaksForEvent,
}));

vi.mock('../achievement-progress.js', () => ({
  processAchievementCriteriaForEvent: mocks.processAchievementCriteriaForEvent,
}));

vi.mock('@gami/rewards', () => ({
  qualifyReferral: mocks.qualifyReferral,
}));

vi.mock('../challenge-processor.js', () => ({
  processChallengesForEvent: mocks.processChallengesForEvent,
  dispatchPendingChallengeRewards: mocks.dispatchPendingChallengeRewards,
}));

vi.mock('../mechanics.js', () => ({
  processSharedGoalsForEvent: mocks.processSharedGoalsForEvent,
  payGoalPrizes: mocks.payGoalPrizes,
}));

vi.mock('../abuse.js', () => ({
  checkVelocity: mocks.checkVelocity,
}));

vi.mock('@gami/leaderboards', () => ({
  joinLeaguesForUser: mocks.joinLeaguesForUser,
}));

vi.mock('../notification-dispatcher.js', () => ({
  dispatchPendingNotifications: mocks.dispatchPendingNotifications,
}));

vi.mock('../outbox-poller.js', () => ({
  isOutboxPollerActive: () => state.outboxPollerActive,
}));

vi.mock('@gami/queue', () => ({
  publishRealtime: mocks.publishRealtime,
}));

import { processEventJob } from '../processor.js';

describe('processEventJob', () => {
  const baseEvent = {
    id: 'evt_1',
    projectId: 'prj_1',
    userId: 'usr_1',
    type: 'lesson_completed',
    payload: { score: 95 },
    occurredAt: new Date('2026-06-01T10:00:00Z'),
  };

  beforeEach(() => {
    state.eventRow = { ...baseEvent };
    state.rules = [
      {
        id: 'rule_1',
        projectId: 'prj_1',
        name: 'Rule 1',
        trigger: 'lesson_completed',
        conditions: null,
        actions: [],
        enabled: true,
      },
      {
        id: 'rule_2',
        projectId: 'prj_1',
        name: 'Rule 2',
        trigger: 'lesson_completed',
        conditions: null,
        actions: [],
        enabled: true,
      },
    ];
    state.organizationId = 'org_1';
    state.features = {
      streaks: true,
      achievements: true,
      referrals: true,
      challenges: true,
      journeys: true,
      teams: true,
      boosts_limits: true,
      leagues: true,
      realtime: true,
    };
    state.outboxPollerActive = false;

    vi.clearAllMocks();
    mocks.featuresFor.mockImplementation(async () => ({ ...state.features }));
    mocks.executeRuleForEvent.mockResolvedValue({ status: 'completed' });
    mocks.processStreaksForEvent.mockResolvedValue(1);
    mocks.processAchievementCriteriaForEvent.mockResolvedValue(undefined);
    mocks.qualifyReferral.mockResolvedValue(undefined);
    mocks.processChallengesForEvent.mockResolvedValue({
      processedChallengesCount: 0,
      completedChallengesCount: 0,
    });
    mocks.dispatchPendingChallengeRewards.mockResolvedValue({
      processedCount: 0,
      completedCount: 0,
    });
    mocks.processSharedGoalsForEvent.mockResolvedValue({ counted: 0, completed: 0 });
    mocks.payGoalPrizes.mockResolvedValue(0);
    mocks.checkVelocity.mockResolvedValue(0);
    mocks.joinLeaguesForUser.mockResolvedValue(undefined);
    mocks.dispatchPendingNotifications.mockResolvedValue({
      processedCount: 0,
      completedCount: 0,
    });
    mocks.publishRealtime.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('skips processing and returns zero counts when the canonical event is missing', async () => {
    state.eventRow = null;

    const result = await processEventJob('evt_missing');

    expect(result).toEqual({
      eventId: 'evt_missing',
      processedRulesCount: 0,
      completedRulesCount: 0,
    });
    expect(mocks.executeRuleForEvent).not.toHaveBeenCalled();
    expect(mocks.featuresFor).not.toHaveBeenCalled();
    expect(mocks.publishRealtime).not.toHaveBeenCalled();
  });

  it('isolates individual rule failures and counts only completed rules', async () => {
    state.rules.push({
      id: 'rule_3',
      projectId: 'prj_1',
      name: 'Rule 3',
      trigger: 'lesson_completed',
      conditions: null,
      actions: [],
      enabled: true,
    });

    mocks.executeRuleForEvent
      .mockResolvedValueOnce({ status: 'completed' })
      .mockResolvedValueOnce({ status: 'failed', error: 'action blew up' })
      .mockResolvedValueOnce({ status: 'skipped' });

    const result = await processEventJob('evt_1');

    expect(result).toEqual({
      eventId: 'evt_1',
      processedRulesCount: 3,
      completedRulesCount: 1,
    });
    expect(mocks.executeRuleForEvent).toHaveBeenCalledTimes(3);
  });

  it('forwards the replay option to executeRuleForEvent', async () => {
    await processEventJob('evt_1', { replay: true });

    expect(mocks.executeRuleForEvent).toHaveBeenCalledTimes(2);
    expect(mocks.executeRuleForEvent).toHaveBeenNthCalledWith(
      1,
      state.rules[0],
      expect.objectContaining({ id: 'evt_1', projectId: 'prj_1', userId: 'usr_1' }),
      { replay: true }
    );
    expect(mocks.executeRuleForEvent).toHaveBeenNthCalledWith(
      2,
      state.rules[1],
      expect.objectContaining({ id: 'evt_1' }),
      { replay: true }
    );
  });

  it('gates downstream stages by organization feature flags and null userId', async () => {
    state.features = {
      streaks: false,
      achievements: false,
      referrals: false,
      challenges: false,
      journeys: false,
      teams: false,
      boosts_limits: false,
      leagues: false,
      realtime: false,
    };

    await processEventJob('evt_1');

    expect(mocks.featuresFor).toHaveBeenCalledWith('org_1');
    expect(mocks.processStreaksForEvent).not.toHaveBeenCalled();
    expect(mocks.processAchievementCriteriaForEvent).not.toHaveBeenCalled();
    expect(mocks.qualifyReferral).not.toHaveBeenCalled();
    expect(mocks.processChallengesForEvent).not.toHaveBeenCalled();
    expect(mocks.dispatchPendingChallengeRewards).not.toHaveBeenCalled();
    expect(mocks.processSharedGoalsForEvent).not.toHaveBeenCalled();
    expect(mocks.payGoalPrizes).not.toHaveBeenCalled();
    expect(mocks.checkVelocity).not.toHaveBeenCalled();
    expect(mocks.joinLeaguesForUser).not.toHaveBeenCalled();
    expect(mocks.publishRealtime).not.toHaveBeenCalled();
    // Standalone notification drain still runs when the outbox poller is inactive.
    expect(mocks.dispatchPendingNotifications).toHaveBeenCalledWith(50);

    // Enable everything, but send an anonymous event (userId: null) and active poller.
    vi.clearAllMocks();
    state.features = {
      streaks: true,
      achievements: true,
      referrals: true,
      challenges: true,
      journeys: false,
      teams: true,
      boosts_limits: true,
      leagues: true,
      realtime: true,
    };
    state.eventRow = { ...baseEvent, userId: null };
    state.outboxPollerActive = true;
    mocks.processSharedGoalsForEvent.mockResolvedValue({ counted: 1, completed: 2 });

    await processEventJob('evt_1');

    expect(mocks.processStreaksForEvent).toHaveBeenCalledTimes(1);
    expect(mocks.processAchievementCriteriaForEvent).toHaveBeenCalledTimes(1);
    expect(mocks.processChallengesForEvent).toHaveBeenCalledWith(expect.any(Object), {
      journeys: false,
    });
    expect(mocks.dispatchPendingChallengeRewards).not.toHaveBeenCalled();
    expect(mocks.processSharedGoalsForEvent).toHaveBeenCalledTimes(1);
    expect(mocks.payGoalPrizes).toHaveBeenCalledWith(100);
    expect(mocks.qualifyReferral).not.toHaveBeenCalled();
    expect(mocks.checkVelocity).not.toHaveBeenCalled();
    expect(mocks.joinLeaguesForUser).not.toHaveBeenCalled();
    expect(mocks.dispatchPendingNotifications).not.toHaveBeenCalled();
    expect(mocks.publishRealtime).toHaveBeenCalledWith({ projectId: 'prj_1', userId: null });
  });

  it('continues running remaining stages on failure and throws AggregateError for BullMQ retry', async () => {
    const streakErr = new Error('streak db down');
    const goalErr = new Error('goal timeout');
    const notifErr = new Error('notif fail');

    mocks.processStreaksForEvent.mockRejectedValueOnce(streakErr);
    mocks.processSharedGoalsForEvent.mockRejectedValueOnce(goalErr);
    mocks.dispatchPendingNotifications.mockRejectedValueOnce(notifErr);

    const promise = processEventJob('evt_1');
    await expect(promise).rejects.toBeInstanceOf(AggregateError);

    try {
      await promise;
    } catch (err) {
      const agg = err as AggregateError;
      expect(agg.message).toBe(
        'Event evt_1 failed in processing stage(s): streaks, shared_goals, notifications'
      );
      expect(agg.errors).toEqual([streakErr, goalErr, notifErr]);
    }

    // All non-failing sibling stages still executed despite the failures.
    expect(mocks.processAchievementCriteriaForEvent).toHaveBeenCalledTimes(1);
    expect(mocks.qualifyReferral).toHaveBeenCalledWith('prj_1', 'usr_1', 'lesson_completed');
    expect(mocks.processChallengesForEvent).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchPendingChallengeRewards).toHaveBeenCalledWith(50);
    expect(mocks.checkVelocity).toHaveBeenCalledWith('prj_1', 'usr_1');
    expect(mocks.joinLeaguesForUser).toHaveBeenCalledWith('prj_1', 'usr_1');
    expect(mocks.publishRealtime).toHaveBeenCalledWith({ projectId: 'prj_1', userId: 'usr_1' });
  });
});
