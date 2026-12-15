// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiJsonMock = vi.fn();

vi.mock('@/lib/api-client', () => ({
  apiJson: (...args: unknown[]) => apiJsonMock(...args),
}));

import { userDetailKeys, useUserDetail, type UserDetailTab } from '../use-user-detail';

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

describe('useUserDetail', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    apiJsonMock.mockReset();
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
  });

  it('does not fetch when projectId is null', () => {
    const { result } = renderHook(
      () =>
        useUserDetail({
          projectId: null,
          userId: 'usr_1',
          tab: 'overview',
          ledgerPage: 1,
          ledgerPageSize: 25,
        }),
      { wrapper: createWrapper(queryClient) }
    );

    expect(result.current.base).toBeNull();
    expect(result.current.user.loading).toBe(false);
    expect(apiJsonMock).not.toHaveBeenCalled();
  });

  it('loads overview queries and lazily loads tab-specific queries when switching tabs', async () => {
    apiJsonMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/users/usr_1')) {
        return {
          id: 'usr_1',
          externalId: 'ext_1',
          name: 'Ada',
          email: 'ada@example.com',
          active: true,
          rankingHidden: false,
          createdAt: '2026-01-01T00:00:00Z',
        };
      }
      if (url.endsWith('/xp')) return { totalXp: 350 };
      if (url.includes('/leaderboard/')) return { rank: 2, totalUsers: 40, entry: { levelName: 'Silver' } };
      if (url.endsWith('/streaks')) return { data: [] };
      if (url.includes('/xp/ledger')) return { data: [], total: 0 };
      if (url.includes('/streaks/history')) return { data: [{ id: 'h1', streakKey: 'daily', change: 'started', current: 1, freezesUsed: 0, brokenStreak: 0, createdAt: '2026-01-01T00:00:00Z' }] };
      if (url.endsWith('/challenges')) {
        return {
          challenges: [
            { challengeId: 'c1', name: 'Active', description: null, enabled: true, target: 5, progress: 2, completed: false, percent: 40 },
            { challengeId: 'c2', name: 'Disabled', description: null, enabled: false, target: 5, progress: 0, completed: false, percent: 0 },
          ],
        };
      }
      if (url.endsWith('/achievements/progress')) return { data: [] };
      if (url.endsWith('/achievements')) return { data: [] };
      return {};
    });

    const { result, rerender } = renderHook(
      ({ tab }: { tab: UserDetailTab }) =>
        useUserDetail({
          projectId: 'prj_1',
          userId: 'usr_1',
          tab,
          ledgerPage: 1,
          ledgerPageSize: 25,
        }),
      {
        initialProps: { tab: 'overview' as UserDetailTab },
        wrapper: createWrapper(queryClient),
      }
    );

    await waitFor(() => expect(result.current.user.data?.name).toBe('Ada'));
    expect(result.current.balance.data).toBe(350);
    expect(result.current.rank.data).toEqual({ rank: 2, totalUsers: 40, levelName: 'Silver' });
    expect(apiJsonMock.mock.calls.some(([u]) => String(u).includes('/streaks/history'))).toBe(false);
    expect(apiJsonMock.mock.calls.some(([u]) => String(u).endsWith('/challenges'))).toBe(false);

    rerender({ tab: 'streaks' });
    await waitFor(() => expect(result.current.history.data).toHaveLength(1));

    rerender({ tab: 'challenges' });
    await waitFor(() => expect(result.current.challenges.data).toHaveLength(1));
    expect(result.current.challenges.data[0]?.name).toBe('Active');

    rerender({ tab: 'achievements' });
    await waitFor(() =>
      expect(apiJsonMock).toHaveBeenCalledWith('/api/projects/prj_1/users/usr_1/achievements/progress')
    );
    expect(apiJsonMock).toHaveBeenCalledWith('/api/projects/prj_1/users/usr_1/achievements');
  });

  it('adjusts XP with default reason fallback and invalidates xp, ledger, and rank queries', async () => {
    apiJsonMock.mockResolvedValue({ data: [], total: 0, totalXp: 100 });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(
      () =>
        useUserDetail({
          projectId: 'prj_1',
          userId: 'usr_1',
          tab: 'overview',
          ledgerPage: 1,
          ledgerPageSize: 25,
        }),
      { wrapper: createWrapper(queryClient) }
    );

    await waitFor(() => expect(result.current.user.loading).toBe(false));

    await act(async () => {
      await result.current.adjustXp({ amount: 50, reason: '   ' });
    });

    const postCall = apiJsonMock.mock.calls.find(
      ([u, init]) => String(u).endsWith('/xp/adjust') && init?.method === 'POST'
    );
    expect(postCall).toBeTruthy();
    const parsedBody = JSON.parse(String(postCall![1].body));
    expect(parsedBody.amount).toBe(50);
    expect(parsedBody.reason).toBe('Manual adjustment');
    expect(parsedBody.idempotencyKey).toMatch(/^adj_/);

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: userDetailKeys.xp('prj_1', 'usr_1'),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: userDetailKeys.ledgerPrefix('prj_1', 'usr_1'),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: userDetailKeys.rank('prj_1', 'usr_1'),
    });
  });

  it('optimistically toggles rankingHidden and rolls back on failure', async () => {
    let rejectRanking!: (err: Error) => void;
    apiJsonMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.endsWith('/ranking') && init?.method === 'POST') {
        return new Promise((_resolve, reject) => {
          rejectRanking = reject;
        });
      }
      if (url.endsWith('/users/usr_1')) {
        return Promise.resolve({
          id: 'usr_1',
          externalId: 'ext_1',
          name: 'Ada',
          email: null,
          active: true,
          rankingHidden: false,
          createdAt: '2026-01-01T00:00:00Z',
        });
      }
      return Promise.resolve({ data: [], total: 0, totalXp: 0 });
    });

    const { result } = renderHook(
      () =>
        useUserDetail({
          projectId: 'prj_1',
          userId: 'usr_1',
          tab: 'overview',
          ledgerPage: 1,
          ledgerPageSize: 25,
        }),
      { wrapper: createWrapper(queryClient) }
    );

    await waitFor(() => expect(result.current.user.data?.rankingHidden).toBe(false));

    let pending!: Promise<unknown>;
    act(() => {
      pending = result.current.setRankingHidden(true).catch(() => undefined);
    });

    await waitFor(() => {
      expect(
        queryClient.getQueryData<{ rankingHidden?: boolean }>(
          userDetailKeys.profile('prj_1', 'usr_1')
        )?.rankingHidden
      ).toBe(true);
    });

    await act(async () => {
      rejectRanking(new Error('Save failed'));
      await pending;
    });

    await waitFor(() => {
      expect(
        queryClient.getQueryData<{ rankingHidden?: boolean }>(
          userDetailKeys.profile('prj_1', 'usr_1')
        )?.rankingHidden
      ).toBe(false);
    });
  });

  it('clears snapshot caches and invalidates live queries on refreshLive', async () => {
    apiJsonMock.mockResolvedValue({ data: [], total: 0, totalXp: 0 });
    const removeSpy = vi.spyOn(queryClient, 'removeQueries');
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const { result } = renderHook(
      () =>
        useUserDetail({
          projectId: 'prj_1',
          userId: 'usr_1',
          tab: 'overview',
          ledgerPage: 1,
          ledgerPageSize: 25,
        }),
      { wrapper: createWrapper(queryClient) }
    );

    await waitFor(() => expect(result.current.user.loading).toBe(false));

    act(() => {
      result.current.refreshLive();
    });

    expect(removeSpy).toHaveBeenCalledWith({ queryKey: ['/api/projects/prj_1/users/usr_1/xp'] });
    expect(removeSpy).toHaveBeenCalledWith({
      queryKey: ['/api/projects/prj_1/users/usr_1/streaks'],
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: userDetailKeys.xp('prj_1', 'usr_1') });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: userDetailKeys.ledgerPrefix('prj_1', 'usr_1'),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: userDetailKeys.streaks('prj_1', 'usr_1'),
    });
  });
});
