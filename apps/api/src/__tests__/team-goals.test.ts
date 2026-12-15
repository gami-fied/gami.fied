import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import Fastify from 'fastify';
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

interface TeamRow {
  id: string;
  projectId: string;
  key: string;
  name: string;
  imageUrl: string | null;
  maxMembers: number | null;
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
}

interface ContributionRow {
  id: string;
  projectId: string;
  goalId: string;
  scopeKey: string;
  userId: string;
  amount: number;
  paidAt: Date | null;
}

const state = vi.hoisted(() => ({
  goals: [] as GoalRow[],
  teams: [] as TeamRow[],
  teamMembers: [] as TeamMemberRow[],
  progress: [] as ProgressRow[],
  contributions: [] as ContributionRow[],
}));

const compileSql = (expr?: SQL) => (expr ? dialect.sqlToQuery(expr) : { sql: '', params: [] as unknown[] });

vi.mock('../authorization/index.js', () => ({
  requireProjectAccess: vi.fn(async () => true),
}));

vi.mock('@gami/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@gami/database')>();

  const makeHandle = () => {
    const handle = {
      select: (fields?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          const chain = {
            innerJoin: () => chain,
            where: (cond?: SQL) => {
              const { params } = compileSql(cond);
              if (table === actual.sharedGoals) {
                const [projectId, enabled] = params as [string, boolean];
                const rows = state.goals.filter((g) => g.projectId === projectId && g.enabled === enabled);
                return {
                  orderBy: () => Promise.resolve(rows),
                };
              }
              if (table === actual.teamMembers && fields && 'team' in fields) {
                const [projectId, userId] = params as [string, string];
                const membership = state.teamMembers.find((m) => m.projectId === projectId && m.userId === userId);
                const team = membership ? state.teams.find((t) => t.id === membership.teamId) : undefined;
                return Promise.resolve(team ? [{ team }] : []);
              }
              if (table === actual.sharedGoalProgress) {
                const goalIds = params as string[];
                return Promise.resolve(state.progress.filter((p) => goalIds.includes(p.goalId)));
              }
              if (table === actual.sharedGoalContributions) {
                const goalIds = params.slice(0, -1) as string[];
                const userId = params.at(-1) as string;
                return Promise.resolve(
                  state.contributions.filter((c) => goalIds.includes(c.goalId) && c.userId === userId)
                );
              }
              if (table === actual.teams) {
                const [projectId, idRef, keyRef] = params as [string, string, string];
                return Promise.resolve(
                  state.teams.filter((t) => t.projectId === projectId && (t.id === idRef || t.key === keyRef))
                );
              }
              return Promise.resolve([]);
            },
          };
          return chain;
        },
      }),
      delete: (table: unknown) => ({
        where: (cond?: SQL) => {
          const { sql: whereSql, params } = compileSql(cond);
          if (table === actual.sharedGoalProgress) {
            const [projectId, scopeKey] = params as [string, string];
            state.progress = state.progress.filter((p) => !(p.projectId === projectId && p.scopeKey === scopeKey));
          } else if (table === actual.sharedGoalContributions) {
            const [projectId, scopeKey] = params as [string, string];
            const onlyUnpaid = whereSql.includes('"paid_at" is null');
            state.contributions = state.contributions.filter((c) => {
              if (c.projectId !== projectId || c.scopeKey !== scopeKey) return true;
              return onlyUnpaid ? c.paidAt !== null : false;
            });
          } else if (table === actual.teams) {
            const [teamId] = params as [string];
            state.teams = state.teams.filter((t) => t.id !== teamId);
          }
          return Promise.resolve([]);
        },
      }),
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(handle),
    };
    return handle;
  };

  return { ...actual, db: makeHandle() };
});

import { goalsForPlayer, teamRoutes } from '../mechanics/teams.js';

describe('team goals view and team deletion (AUD-112)', () => {
  const projectId = 'prj_1';
  const goalId = 'goal_1';

  beforeEach(() => {
    const now = new Date('2026-06-01T00:00:00Z');
    state.goals = [
      {
        id: goalId,
        projectId,
        key: 'distance',
        name: 'Team Distance',
        description: null,
        scope: 'team',
        trigger: 'run_logged',
        filters: null,
        amountField: 'payload.km',
        target: 100,
        startAt: null,
        endAt: null,
        rewards: [{ type: 'xp', amount: 50 }],
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    ];
    state.teams = [
      { id: 'team_red', projectId, key: 'red', name: 'Red', imageUrl: null, maxMembers: null, createdAt: now, updatedAt: now },
      { id: 'team_blue', projectId, key: 'blue', name: 'Blue', imageUrl: null, maxMembers: null, createdAt: now, updatedAt: now },
    ];
    state.teamMembers = [{ id: 'tm_1', projectId, teamId: 'team_blue', userId: 'usr_1' }];
    state.progress = [
      { id: 'sgp_red', projectId, goalId, scopeKey: 'team_red', progress: 40, completedAt: null },
      { id: 'sgp_blue', projectId, goalId, scopeKey: 'team_blue', progress: 25, completedAt: null },
    ];
    state.contributions = [
      { id: 'sgc_1', projectId, goalId, scopeKey: 'team_red', userId: 'usr_1', amount: 40, paidAt: null },
    ];
  });

  it('scopes myContribution to the player active team and does not leak a prior team contribution', async () => {
    const [goalView] = await goalsForPlayer(projectId, 'usr_1', new Date('2026-06-02T00:00:00Z'));
    expect(goalView).toMatchObject({
      key: 'distance',
      team: { key: 'blue', name: 'Blue' },
      progress: 25,
      myContribution: 0,
    });

    // When the player leaves all teams, myContribution is also 0.
    state.teamMembers = [];
    const [noTeamView] = await goalsForPlayer(projectId, 'usr_1', new Date('2026-06-02T00:00:00Z'));
    expect(noTeamView).toMatchObject({ team: null, progress: 0, myContribution: 0 });

    // When the player contributes on team_blue, myContribution reflects team_blue.
    state.teamMembers = [{ id: 'tm_1', projectId, teamId: 'team_blue', userId: 'usr_1' }];
    state.contributions[0] = { id: 'sgc_1', projectId, goalId, scopeKey: 'team_blue', userId: 'usr_1', amount: 30, paidAt: null };
    state.progress[1]!.progress = 55;
    const [blueView] = await goalsForPlayer(projectId, 'usr_1', new Date('2026-06-02T00:00:00Z'));
    expect(blueView).toMatchObject({
      team: { key: 'blue', name: 'Blue' },
      progress: 55,
      myContribution: 30,
    });
  });

  it('deletes only unpaid contributions when a team is deleted so paid payout guards survive', async () => {
    state.contributions = [
      { id: 'sgc_paid', projectId, goalId, scopeKey: 'team_red', userId: 'usr_paid', amount: 100, paidAt: new Date('2026-06-01T12:00:00Z') },
      { id: 'sgc_unpaid', projectId, goalId, scopeKey: 'team_red', userId: 'usr_unpaid', amount: 20, paidAt: null },
    ];

    const app = Fastify();
    await app.register(teamRoutes);
    const res = await app.inject({ method: 'DELETE', url: `/api/projects/${projectId}/teams/team_red` });
    await app.close();

    expect(res.statusCode).toBe(204);
    expect(state.teams.map((t) => t.id)).toEqual(['team_blue']);
    expect(state.progress.map((p) => p.scopeKey)).toEqual(['team_blue']);
    expect(state.contributions).toHaveLength(1);
    expect(state.contributions[0]!.id).toBe('sgc_paid');
  });
});
