import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dialect = new PgDialect();

interface GoalRow {
  id: string;
  projectId: string;
  key: string;
  name: string;
  description: string | null;
  scope: 'community' | 'team';
  trigger: string;
  filters: unknown[] | null;
  amountField: string | null;
  target: number;
  startAt: Date | null;
  endAt: Date | null;
  rewards: unknown[];
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface TeamMemberRow {
  id: string;
  projectId: string;
  teamId: string;
  userId: string;
}

interface ProgressRow {
  id: string;
  projectId: string;
  goalId: string;
  scopeKey: string;
  progress: number;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface ContributionRow {
  id: string;
  projectId: string;
  goalId: string;
  scopeKey: string;
  userId: string;
  amount: number;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface GoalEventRow {
  id: string;
  projectId: string;
  goalId: string;
  eventId: string;
}

const state = vi.hoisted(() => ({
  goals: [] as GoalRow[],
  teamMembers: [] as TeamMemberRow[],
  progress: [] as ProgressRow[],
  contributions: [] as ContributionRow[],
  goalEvents: [] as GoalEventRow[],
  grantedPrizes: [] as { projectId: string; userId: string; source: string; reason: string; prizes: unknown[]; metadata?: Record<string, unknown> }[],
  paidSources: new Set<string>(),
  notifications: [] as { userId: string; sourceId: string }[],
  webhooks: [] as { eventId: string; data: Record<string, unknown> }[],
  lastContributionSql: '' as string,
  lastContributionSetWhereSql: '' as string,
}));

const compileSql = (expr?: SQL) => (expr ? dialect.sqlToQuery(expr) : { sql: '', params: [] as unknown[] });

vi.mock('@gami/rewards', () => ({
  describePrizes: (prizes: { type: string }[]) => prizes.map((p) => p.type).join(', '),
  grantPrizes: vi.fn(async (_tx: unknown, input: { projectId: string; userId: string; prizes: unknown[]; reason: string; source: string; metadata?: Record<string, unknown> }) => {
    // Mirrors packages/rewards/src/prizes.ts idempotency keyed by `source`.
    if (state.paidSources.has(input.source)) return;
    state.paidSources.add(input.source);
    state.grantedPrizes.push(input);
  }),
}));

vi.mock('@gami/notifications', () => ({
  createNotificationIntent: vi.fn(async (_tx: unknown, input: { userId: string; sourceId: string }) => {
    state.notifications.push({ userId: input.userId, sourceId: input.sourceId });
  }),
}));

vi.mock('@gami/webhooks', () => ({
  createWebhookDelivery: vi.fn(async (_tx: unknown, input: { eventId: string; data: Record<string, unknown> }) => {
    state.webhooks.push({ eventId: input.eventId, data: input.data });
  }),
}));

vi.mock('@gami/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/database')>();

  const makeHandle = () => {
    const handle = {
      select: (fields?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          const chain = {
            _where: undefined as SQL | undefined,
            _joins: [] as unknown[],
            innerJoin(joinTable: unknown) {
              chain._joins.push(joinTable);
              return chain;
            },
            where(cond?: SQL) {
              chain._where = cond;
              if (table === actual.sharedGoals) {
                const { params } = compileSql(cond);
                const [projectId, enabled, trigger] = params as [string, boolean, string];
                return Promise.resolve(
                  state.goals.filter((g) => g.projectId === projectId && g.enabled === enabled && g.trigger === trigger)
                );
              }
              if (table === actual.teamMembers) {
                const { params } = compileSql(cond);
                const [projectId, userId] = params as [string, string];
                const match = state.teamMembers.find((m) => m.projectId === projectId && m.userId === userId);
                return Promise.resolve(match ? [{ teamId: match.teamId }] : []);
              }
              return chain;
            },
            limit() {
              return chain;
            },
            for() {
              // payGoalPrizes query
              if (fields && table === actual.sharedGoalContributions) {
                const { sql: whereSql, params } = compileSql(chain._where);
                const tried = whereSql.includes('not in') ? (params as string[]) : [];
                for (const contribution of state.contributions) {
                  if (contribution.paidAt !== null) continue;
                  if (tried.includes(contribution.id)) continue;
                  const goal = state.goals.find((g) => g.id === contribution.goalId);
                  const prog = state.progress.find((p) => p.goalId === contribution.goalId && p.scopeKey === contribution.scopeKey);
                  if (goal && prog && prog.completedAt !== null) {
                    return Promise.resolve([{ contribution: { ...contribution }, goal: { ...goal } }]);
                  }
                }
                return Promise.resolve([]);
              }
              return Promise.resolve([]);
            },
          };
          return chain;
        },
      }),
      insert: (table: unknown) => ({
        values: (val: Record<string, unknown>) => {
          const builder = {
            _conflictMode: '' as '' | 'nothing' | 'update',
            _conflictConfig: undefined as { target?: unknown; set?: Record<string, unknown>; setWhere?: SQL } | undefined,
            onConflictDoNothing() {
              builder._conflictMode = 'nothing';
              if (table === actual.sharedGoalProgress) {
                const exists = state.progress.some((p) => p.goalId === val['goalId'] && p.scopeKey === val['scopeKey']);
                if (!exists) {
                  const now = new Date();
                  state.progress.push({
                    id: val['id'] as string,
                    projectId: val['projectId'] as string,
                    goalId: val['goalId'] as string,
                    scopeKey: val['scopeKey'] as string,
                    progress: 0,
                    completedAt: null,
                    createdAt: now,
                    updatedAt: now,
                  });
                }
                return Promise.resolve([]);
              }
              return builder;
            },
            onConflictDoUpdate(config: { target: unknown; set: Record<string, unknown>; setWhere?: SQL }) {
              builder._conflictMode = 'update';
              builder._conflictConfig = config;
              if (table === actual.sharedGoalContributions) {
                const existing = state.contributions.find((c) => c.goalId === val['goalId'] && c.userId === val['userId']);
                const compiledWhere = compileSql(config.setWhere);
                state.lastContributionSetWhereSql = compiledWhere.sql;
                const amountExpr = config.set['amount'] as SQL | undefined;
                if (amountExpr) {
                  state.lastContributionSql = compileSql(amountExpr).sql;
                }

                if (!existing) {
                  const now = new Date();
                  state.contributions.push({
                    id: val['id'] as string,
                    projectId: val['projectId'] as string,
                    goalId: val['goalId'] as string,
                    scopeKey: val['scopeKey'] as string,
                    userId: val['userId'] as string,
                    amount: val['amount'] as number,
                    paidAt: null,
                    createdAt: now,
                    updatedAt: now,
                  });
                } else {
                  // Enforce `setWhere: isNull(sharedGoalContributions.paidAt)` when present.
                  const hasPaidAtNullGuard = compiledWhere.sql.includes('"paid_at" is null');
                  if (!hasPaidAtNullGuard || existing.paidAt === null) {
                    const nextScopeKey = (config.set['scopeKey'] as string | undefined) ?? existing.scopeKey;
                    const inc = val['amount'] as number;
                    existing.amount = existing.scopeKey === nextScopeKey ? existing.amount + inc : inc;
                    existing.scopeKey = nextScopeKey;
                    existing.updatedAt = (config.set['updatedAt'] as Date | undefined) ?? new Date();
                  }
                }
              }
              return Promise.resolve([]);
            },
            returning() {
              if (table === actual.sharedGoalEvents) {
                const exists = state.goalEvents.some((e) => e.goalId === val['goalId'] && e.eventId === val['eventId']);
                if (exists) return Promise.resolve([]);
                const row: GoalEventRow = {
                  id: val['id'] as string,
                  projectId: val['projectId'] as string,
                  goalId: val['goalId'] as string,
                  eventId: val['eventId'] as string,
                };
                state.goalEvents.push(row);
                return Promise.resolve([{ id: row.id }]);
              }
              return Promise.resolve([]);
            },
          };
          return builder;
        },
      }),
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: (cond?: SQL) => {
            const { sql: whereSql, params } = compileSql(cond);
            if (table === actual.sharedGoalProgress) {
              if ('progress' in values) {
                const amount = compileSql(values['progress'] as SQL).params[0] as number;
                const [goalId, scopeKey] = params as [string, string];
                const row = state.progress.find((p) => p.goalId === goalId && p.scopeKey === scopeKey && p.completedAt === null);
                return {
                  returning: () => {
                    if (!row) return Promise.resolve([]);
                    row.progress += amount;
                    row.updatedAt = (values['updatedAt'] as Date) ?? new Date();
                    return Promise.resolve([{ ...row }]);
                  },
                };
              }
              if ('completedAt' in values) {
                const [id] = params as [string];
                const row = state.progress.find((p) => p.id === id);
                if (row) row.completedAt = values['completedAt'] as Date;
                return Promise.resolve([]);
              }
            }
            if (table === actual.sharedGoalContributions) {
              const [id] = params as [string];
              const row = state.contributions.find((c) => c.id === id);
              if (row && whereSql.includes('"id"')) {
                row.paidAt = values['paidAt'] as Date;
              }
              return Promise.resolve([]);
            }
            return Promise.resolve([]);
          },
        }),
      }),
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(handle),
    };
    return handle;
  };

  const db = makeHandle();
  return { ...actual, db };
});

import { payGoalPrizes, processSharedGoalsForEvent } from '../mechanics.js';

describe('shared team goals: team-switch and duplicate-payout prevention (AUD-112)', () => {
  const projectId = 'prj_1';
  const goalId = 'goal_team_1';

  const setTeam = (userId: string, teamId: string | null) => {
    state.teamMembers = state.teamMembers.filter((m) => !(m.projectId === projectId && m.userId === userId));
    if (teamId) {
      state.teamMembers.push({ id: `tm_${userId}_${teamId}`, projectId, teamId, userId });
    }
  };

  const makeEvent = (id: string, userId: string, km: number) => ({
    id,
    projectId,
    userId,
    type: 'run_logged',
    payload: { km },
    occurredAt: new Date('2026-06-01T12:00:00Z'),
  });

  beforeEach(() => {
    state.goals = [
      {
        id: goalId,
        projectId,
        key: 'team-100km',
        name: '100 km Team Run',
        description: null,
        scope: 'team',
        trigger: 'run_logged',
        filters: null,
        amountField: 'payload.km',
        target: 100,
        startAt: null,
        endAt: null,
        rewards: [{ type: 'currency', currency: 'gems', amount: 50 }],
        enabled: true,
        createdAt: new Date('2026-06-01T00:00:00Z'),
        updatedAt: new Date('2026-06-01T00:00:00Z'),
      },
    ];
    state.teamMembers = [];
    state.progress = [];
    state.contributions = [];
    state.goalEvents = [];
    state.grantedPrizes = [];
    state.paidSources.clear();
    state.notifications = [];
    state.webhooks = [];
    state.lastContributionSql = '';
    state.lastContributionSetWhereSql = '';
  });

  it('re-scopes unpaid contribution to the new team without carrying prior team amount and pays only once', async () => {
    // Player switches from team_red (40 km) to team_blue (60 + 40 km) before either completes.
    setTeam('usr_p1', 'team_red');
    await processSharedGoalsForEvent(makeEvent('evt_1', 'usr_p1', 40));

    expect(state.contributions).toHaveLength(1);
    expect(state.contributions[0]).toMatchObject({ scopeKey: 'team_red', amount: 40, paidAt: null });

    setTeam('usr_p1', 'team_blue');
    await processSharedGoalsForEvent(makeEvent('evt_2', 'usr_p1', 60));

    // Scope moved to team_blue and amount reset to 60 (not 40 + 60 = 100).
    expect(state.lastContributionSql).toContain('CASE WHEN');
    expect(state.lastContributionSetWhereSql).toContain('"paid_at" is null');
    expect(state.contributions).toHaveLength(1);
    expect(state.contributions[0]).toMatchObject({ scopeKey: 'team_blue', amount: 60, paidAt: null });

    // Same team accumulates normally and completes team_blue.
    const finishBlue = await processSharedGoalsForEvent(makeEvent('evt_3', 'usr_p1', 40));
    expect(finishBlue.completed).toBe(1);
    expect(state.contributions[0]).toMatchObject({ scopeKey: 'team_blue', amount: 100, paidAt: null });
    expect(state.progress.find((p) => p.scopeKey === 'team_red')?.progress).toBe(40);
    expect(state.progress.find((p) => p.scopeKey === 'team_blue')?.progress).toBe(100);

    expect(await payGoalPrizes()).toBe(1);
    expect(state.contributions[0]!.paidAt).not.toBeNull();

    // Another teammate later finishes team_red; usr_p1 must not be paid a second time.
    setTeam('usr_p2', 'team_red');
    const finishRed = await processSharedGoalsForEvent(makeEvent('evt_4', 'usr_p2', 60));
    expect(finishRed.completed).toBe(1);
    expect(await payGoalPrizes()).toBe(1);

    const p1Payouts = state.grantedPrizes.filter((p) => p.userId === 'usr_p1');
    expect(p1Payouts).toHaveLength(1);
    expect(p1Payouts[0]!.source).toBe(`goal:${goalId}:usr_p1`);
    expect(state.notifications.filter((n) => n.userId === 'usr_p1')).toHaveLength(1);
  });

  it('prevents duplicate payout when a player is paid on one team, switches teams, and completes the goal again', async () => {
    setTeam('usr_p1', 'team_red');
    const doneRed = await processSharedGoalsForEvent(makeEvent('evt_1', 'usr_p1', 100));
    expect(doneRed.completed).toBe(1);
    expect(await payGoalPrizes()).toBe(1);
    const firstPaidAt = state.contributions[0]!.paidAt;
    expect(firstPaidAt).not.toBeNull();

    // Player switches to team_blue and carries team_blue to completion.
    setTeam('usr_p1', 'team_blue');
    const doneBlue = await processSharedGoalsForEvent(makeEvent('evt_2', 'usr_p1', 100));
    expect(doneBlue.counted).toBe(1);
    expect(doneBlue.completed).toBe(1);
    expect(state.progress.find((p) => p.scopeKey === 'team_blue')?.completedAt).not.toBeNull();

    // Paid contribution record stayed immutable on team_red; payGoalPrizes pays 0.
    expect(state.contributions[0]).toMatchObject({ scopeKey: 'team_red', amount: 100, paidAt: firstPaidAt });
    expect(await payGoalPrizes()).toBe(0);
    expect(state.grantedPrizes).toHaveLength(1);
    expect(state.notifications).toHaveLength(1);
  });

  it('handles A -> B -> A switching before payout and ignores retried events deterministically', async () => {
    setTeam('usr_p1', 'team_red');
    await processSharedGoalsForEvent(makeEvent('evt_1', 'usr_p1', 25));

    setTeam('usr_p1', 'team_blue');
    await processSharedGoalsForEvent(makeEvent('evt_2', 'usr_p1', 30));
    expect(state.contributions[0]).toMatchObject({ scopeKey: 'team_blue', amount: 30 });

    setTeam('usr_p1', 'team_red');
    await processSharedGoalsForEvent(makeEvent('evt_3', 'usr_p1', 15));
    // Retried event must not double-count progress or contribution.
    await processSharedGoalsForEvent(makeEvent('evt_3', 'usr_p1', 15));

    expect(state.contributions[0]).toMatchObject({ scopeKey: 'team_red', amount: 15, paidAt: null });
    expect(state.progress.find((p) => p.scopeKey === 'team_red')?.progress).toBe(40);

    // Teammate finishes team_red.
    setTeam('usr_p2', 'team_red');
    await processSharedGoalsForEvent(makeEvent('evt_4', 'usr_p2', 60));

    expect(await payGoalPrizes()).toBe(2);
    expect(await payGoalPrizes()).toBe(0);
    expect(state.grantedPrizes.filter((p) => p.userId === 'usr_p1')).toHaveLength(1);
    expect(state.grantedPrizes.filter((p) => p.userId === 'usr_p2')).toHaveLength(1);
  });

  it('uses (goalId, userId) source idempotency key so even a recreated row cannot pay twice', async () => {
    setTeam('usr_p1', 'team_red');
    await processSharedGoalsForEvent(makeEvent('evt_1', 'usr_p1', 100));
    expect(await payGoalPrizes()).toBe(1);

    // Simulate the paid row having been deleted externally before switching teams.
    state.contributions = [];
    setTeam('usr_p1', 'team_blue');
    await processSharedGoalsForEvent(makeEvent('evt_2', 'usr_p1', 100));

    expect(await payGoalPrizes()).toBe(1);
    // grantPrizes was invoked with the same goal+user source so only one reward payout occurred.
    expect(state.grantedPrizes).toHaveLength(1);
    expect(state.grantedPrizes[0]!.source).toBe(`goal:${goalId}:usr_p1`);
  });
});
