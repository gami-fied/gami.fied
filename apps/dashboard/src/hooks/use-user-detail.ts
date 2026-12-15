import { apiJson } from '@/lib/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

export type UserDetailTab =
  | 'overview'
  | 'ledger'
  | 'wallet'
  | 'community'
  | 'streaks'
  | 'achievements'
  | 'challenges'
  | 'preview';

export interface UserRecord {
  id: string;
  externalId: string;
  name: string | null;
  email: string | null;
  active: boolean;
  rankingHidden?: boolean;
  createdAt: string;
}

export interface LedgerRow {
  id: string;
  amount: number;
  reason: string;
  ruleId: string | null;
  ruleExecutionId: string | null;
  eventId: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

export interface UserStreak {
  streakId: string;
  key: string;
  name: string;
  cadence: 'daily' | 'weekly';
  current: number;
  longest: number;
  freezes: number;
  atRisk: boolean;
  timeZone: string;
  lastActivityAt: string | null;
}

export interface StreakChange {
  id: string;
  streakKey: string;
  change: 'started' | 'extended' | 'frozen' | 'reset';
  current: number;
  freezesUsed: number;
  brokenStreak: number;
  createdAt: string;
}

export interface ChallengeProgress {
  challengeId: string;
  name: string;
  description: string | null;
  enabled: boolean;
  type?: 'counter' | 'steps';
  recurrence?: 'daily' | 'weekly' | null;
  periodEndsAt?: string | null;
  completions?: number;
  steps?: Array<{ name: string; done: boolean }> | null;
  target: number;
  progress: number;
  completed: boolean;
  percent: number;
}

export interface AchievementProgress {
  achievementId: string;
  key: string;
  name: string;
  hidden: boolean;
  earned: boolean;
  measures: string;
  tier: number;
  tierCount: number;
  tierName: string | null;
  value: number;
  nextTarget: number | null;
  fraction: number;
  complete: boolean;
}

export interface AwardedAchievement {
  id: string;
  achievementName: string;
  achievementKey: string;
  achievementDescription: string | null;
  awardedAt: string;
}

export interface UserRank {
  rank: number;
  totalUsers: number;
  levelName: string | null;
}

export const userDetailKeys = {
  root: (projectId: string | null, userId: string) => ['user-detail', projectId, userId] as const,
  profile: (projectId: string | null, userId: string) => ['user-detail', projectId, userId, 'profile'] as const,
  xp: (projectId: string | null, userId: string) => ['user-detail', projectId, userId, 'xp'] as const,
  rank: (projectId: string | null, userId: string) => ['user-detail', projectId, userId, 'rank'] as const,
  streaks: (projectId: string | null, userId: string) => ['user-detail', projectId, userId, 'streaks'] as const,
  ledgerPrefix: (projectId: string | null, userId: string) => ['user-detail', projectId, userId, 'ledger'] as const,
  ledger: (projectId: string | null, userId: string, page: number, limit: number) =>
    ['user-detail', projectId, userId, 'ledger', page, limit] as const,
  streakHistory: (projectId: string | null, userId: string) =>
    ['user-detail', projectId, userId, 'streak-history'] as const,
  challenges: (projectId: string | null, userId: string) => ['user-detail', projectId, userId, 'challenges'] as const,
  achievementProgress: (projectId: string | null, userId: string) =>
    ['user-detail', projectId, userId, 'achievement-progress'] as const,
  achievements: (projectId: string | null, userId: string) =>
    ['user-detail', projectId, userId, 'achievements'] as const,
};

function sameUserScope(
  projectId: string | null,
  userId: string,
  section: string,
  queryKey: readonly unknown[] | undefined
): boolean {
  return Boolean(
    projectId &&
      queryKey?.[0] === 'user-detail' &&
      queryKey?.[1] === projectId &&
      queryKey?.[2] === userId &&
      queryKey?.[3] === section
  );
}

export function useUserDetail({
  projectId,
  userId,
  tab,
  ledgerPage,
  ledgerPageSize,
}: {
  projectId: string | null;
  userId: string;
  tab: UserDetailTab;
  ledgerPage: number;
  ledgerPageSize: number;
}) {
  const queryClient = useQueryClient();
  const base = projectId ? `/api/projects/${projectId}/users/${encodeURIComponent(userId)}` : null;

  const userQuery = useQuery<UserRecord | null>({
    queryKey: userDetailKeys.profile(projectId, userId),
    enabled: Boolean(base),
    placeholderData: (prev, prevQuery) =>
      sameUserScope(projectId, userId, 'profile', prevQuery?.queryKey) ? prev : undefined,
    queryFn: () => apiJson<UserRecord>(base!),
  });

  const balanceQuery = useQuery<number>({
    queryKey: userDetailKeys.xp(projectId, userId),
    enabled: Boolean(base),
    placeholderData: (prev, prevQuery) =>
      sameUserScope(projectId, userId, 'xp', prevQuery?.queryKey) ? prev : undefined,
    queryFn: async () => {
      const body = await apiJson<{ totalXp?: number }>(`${base}/xp`);
      return body.totalXp ?? 0;
    },
  });

  const rankQuery = useQuery<UserRank | null>({
    queryKey: userDetailKeys.rank(projectId, userId),
    enabled: Boolean(projectId),
    placeholderData: (prev, prevQuery) =>
      sameUserScope(projectId, userId, 'rank', prevQuery?.queryKey) ? prev : undefined,
    queryFn: async () => {
      const body = await apiJson<{
        rank: number;
        totalUsers: number;
        entry?: { levelName?: string | null };
      }>(`/api/projects/${projectId}/leaderboard/${encodeURIComponent(userId)}?period=all_time`);
      return {
        rank: body.rank,
        totalUsers: body.totalUsers,
        levelName: body.entry?.levelName ?? null,
      };
    },
  });

  const streaksQuery = useQuery<UserStreak[]>({
    queryKey: userDetailKeys.streaks(projectId, userId),
    enabled: Boolean(base),
    placeholderData: (prev, prevQuery) =>
      sameUserScope(projectId, userId, 'streaks', prevQuery?.queryKey) ? prev : undefined,
    queryFn: async () => {
      const body = await apiJson<{ data?: UserStreak[] }>(`${base}/streaks`);
      return body.data ?? [];
    },
  });

  const ledgerQuery = useQuery<{ rows: LedgerRow[]; total: number }>({
    queryKey: userDetailKeys.ledger(projectId, userId, ledgerPage, ledgerPageSize),
    enabled: Boolean(base && (tab === 'ledger' || tab === 'overview')),
    placeholderData: (prev, prevQuery) =>
      sameUserScope(projectId, userId, 'ledger', prevQuery?.queryKey) ? prev : undefined,
    queryFn: async () => {
      const body = await apiJson<{ data?: LedgerRow[]; total?: number }>(
        `${base}/xp/ledger?page=${ledgerPage}&limit=${ledgerPageSize}`
      );
      return { rows: body.data ?? [], total: body.total ?? 0 };
    },
  });

  const historyQuery = useQuery<StreakChange[]>({
    queryKey: userDetailKeys.streakHistory(projectId, userId),
    enabled: Boolean(base && tab === 'streaks'),
    queryFn: async () => {
      const body = await apiJson<{ data?: StreakChange[] }>(`${base}/streaks/history?limit=30`);
      return body.data ?? [];
    },
  });

  const challengesQuery = useQuery<ChallengeProgress[]>({
    queryKey: userDetailKeys.challenges(projectId, userId),
    enabled: Boolean(base && tab === 'challenges'),
    queryFn: async () => {
      const body = await apiJson<{ challenges?: ChallengeProgress[] }>(`${base}/challenges`);
      return (body.challenges ?? []).filter((item) => item.enabled);
    },
  });

  const progressQuery = useQuery<AchievementProgress[]>({
    queryKey: userDetailKeys.achievementProgress(projectId, userId),
    enabled: Boolean(base && tab === 'achievements'),
    queryFn: async () => {
      const body = await apiJson<{ data?: AchievementProgress[] }>(`${base}/achievements/progress`);
      return body.data ?? [];
    },
  });

  const achievementsQuery = useQuery<AwardedAchievement[]>({
    queryKey: userDetailKeys.achievements(projectId, userId),
    enabled: Boolean(base && tab === 'achievements'),
    queryFn: async () => {
      const body = await apiJson<{ data?: AwardedAchievement[] }>(`${base}/achievements`);
      return body.data ?? [];
    },
  });

  const adjustXpMutation = useMutation({
    mutationFn: async ({ amount, reason }: { amount: number; reason: string }) => {
      if (!base) throw new Error('No project selected.');
      return apiJson<unknown>(`${base}/xp/adjust`, {
        method: 'POST',
        body: JSON.stringify({
          amount,
          reason: reason.trim() || 'Manual adjustment',
          idempotencyKey: `adj_${crypto.randomUUID()}`,
        }),
      });
    },
    onSuccess: () => {
      if (!projectId) return;
      void queryClient.invalidateQueries({ queryKey: userDetailKeys.xp(projectId, userId) });
      void queryClient.invalidateQueries({ queryKey: userDetailKeys.ledgerPrefix(projectId, userId) });
      void queryClient.invalidateQueries({ queryKey: userDetailKeys.rank(projectId, userId) });
    },
  });

  const rankingHiddenMutation = useMutation({
    mutationFn: async (hidden: boolean) => {
      if (!base) throw new Error('No project selected.');
      return apiJson<unknown>(`${base}/ranking`, {
        method: 'POST',
        body: JSON.stringify({ hidden }),
      });
    },
    onMutate: async (hidden) => {
      if (!projectId) return undefined;
      const key = userDetailKeys.profile(projectId, userId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<UserRecord | null>(key);
      if (previous) {
        queryClient.setQueryData<UserRecord | null>(key, (old) =>
          old ? { ...old, rankingHidden: hidden } : old
        );
      }
      return { previous };
    },
    onError: (_err, _hidden, context) => {
      if (projectId && context?.previous !== undefined) {
        queryClient.setQueryData(userDetailKeys.profile(projectId, userId), context.previous);
      }
    },
    onSettled: () => {
      if (!projectId) return;
      void queryClient.invalidateQueries({ queryKey: userDetailKeys.profile(projectId, userId) });
      void queryClient.invalidateQueries({ queryKey: userDetailKeys.rank(projectId, userId) });
    },
  });

  const refreshLive = useCallback(() => {
    if (!projectId || !base) return;
    // Clear the short-lived apiFetch snapshot cache so live SSE updates always pull fresh data.
    queryClient.removeQueries({ queryKey: [`${base}/xp`] });
    queryClient.removeQueries({ queryKey: [`${base}/streaks`] });
    queryClient.removeQueries({
      predicate: (query) =>
        typeof query.queryKey[0] === 'string' && query.queryKey[0].startsWith(`${base}/xp/ledger`),
    });
    void queryClient.invalidateQueries({ queryKey: userDetailKeys.xp(projectId, userId) });
    void queryClient.invalidateQueries({ queryKey: userDetailKeys.ledgerPrefix(projectId, userId) });
    void queryClient.invalidateQueries({ queryKey: userDetailKeys.streaks(projectId, userId) });
  }, [base, projectId, queryClient, userId]);

  return {
    base,
    user: {
      data: userQuery.data ?? null,
      loading: userQuery.isLoading,
      failed: userQuery.isError,
    },
    balance: {
      data: balanceQuery.data ?? 0,
      loading: balanceQuery.isLoading,
      failed: balanceQuery.isError,
    },
    rank: {
      data: rankQuery.data ?? null,
      loading: rankQuery.isLoading,
      failed: rankQuery.isError,
    },
    streaks: {
      data: streaksQuery.data ?? [],
      loading: streaksQuery.isLoading,
      failed: streaksQuery.isError,
    },
    ledger: {
      data: ledgerQuery.data ?? { rows: [], total: 0 },
      loading: ledgerQuery.isLoading,
      failed: ledgerQuery.isError,
    },
    history: {
      data: historyQuery.data ?? [],
      loading: historyQuery.isLoading,
      failed: historyQuery.isError,
    },
    challenges: {
      data: challengesQuery.data ?? [],
      loading: challengesQuery.isLoading,
      failed: challengesQuery.isError,
    },
    progress: {
      data: progressQuery.data ?? [],
      loading: progressQuery.isLoading,
      failed: progressQuery.isError,
    },
    achievements: {
      data: achievementsQuery.data ?? [],
      loading: achievementsQuery.isLoading,
      failed: achievementsQuery.isError,
    },
    adjustXp: adjustXpMutation.mutateAsync,
    granting: adjustXpMutation.isPending,
    setRankingHidden: rankingHiddenMutation.mutateAsync,
    refreshLive,
  };
}
