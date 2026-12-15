// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse, renderWithProviders } from './test-utils';

const apiFetchMock = vi.fn();
const apiJsonMock = vi.fn();

vi.mock('@/lib/api-client', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
  apiJson: (...args: unknown[]) => apiJsonMock(...args),
}));

vi.mock('../features/context/dashboard-context', () => ({
  useDashboard: () => ({
    selectedProject: { id: 'prj_1', organizationId: 'org_1', name: 'Main App', slug: 'main-app' },
  }),
}));

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({
    role: 'owner',
    roleLabel: 'Owner',
    isPlatformAdmin: false,
    isAdminOrOwner: true,
  }),
}));

vi.mock('@/hooks/use-live-updates', () => ({
  useLiveUpdates: () => false,
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { UserDetailView } from '../features/users/user-detail-view';

describe('UserDetailView', () => {
  let currentXp = 200;
  let rankingHidden = false;

  beforeEach(() => {
    currentXp = 200;
    rankingHidden = false;
    window.history.replaceState(null, '', '/dashboard/users/usr_1');
    apiFetchMock.mockReset();
    apiJsonMock.mockReset();

    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/timeline')) {
        return jsonResponse({ data: [] });
      }
      return jsonResponse({ data: [] });
    });

    apiJsonMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/users/usr_1') && !init?.method) {
        return {
          id: 'usr_1',
          externalId: 'player_1',
          name: 'Ada Lovelace',
          email: 'ada@example.com',
          active: true,
          rankingHidden,
          createdAt: '2026-01-01T00:00:00Z',
        };
      }
      if (url.endsWith('/xp')) return { totalXp: currentXp };
      if (url.includes('/leaderboard/')) {
        return { rank: 3, totalUsers: 50, entry: { levelName: 'Gold' } };
      }
      if (url.endsWith('/streaks')) {
        return {
          data: [
            {
              streakId: 'str_1',
              key: 'daily_login',
              name: 'Daily Login',
              cadence: 'daily',
              current: 5,
              longest: 12,
              freezes: 1,
              atRisk: false,
              timeZone: 'UTC',
              lastActivityAt: null,
            },
          ],
        };
      }
      if (url.includes('/xp/ledger')) {
        return {
          data: [
            {
              id: 'led_1',
              amount: 100,
              reason: 'Lesson completed',
              ruleId: 'rule_1',
              ruleExecutionId: null,
              eventId: null,
              createdAt: '2026-01-02T00:00:00Z',
            },
          ],
          total: 1,
        };
      }
      if (url.includes('/streaks/history')) return { data: [] };
      if (url.endsWith('/challenges')) {
        return {
          challenges: [
            {
              challengeId: 'ch_1',
              name: 'First 5 Lessons',
              description: null,
              enabled: true,
              target: 5,
              progress: 3,
              completed: false,
              percent: 60,
            },
          ],
        };
      }
      if (url.endsWith('/xp/adjust') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        currentXp += body.amount;
        return { totalXp: currentXp };
      }
      if (url.endsWith('/ranking') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        rankingHidden = Boolean(body.hidden);
        return { hidden: rankingHidden };
      }
      return { data: [] };
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('shows TanStack Query loading and error states cleanly', async () => {
    let resolveProfile!: (value: unknown) => void;
    apiJsonMock.mockImplementation((url: string) => {
      if (url.endsWith('/users/usr_1')) {
        return new Promise((resolve) => {
          resolveProfile = resolve;
        });
      }
      if (url.includes('/leaderboard/')) {
        return Promise.resolve({ rank: 1, totalUsers: 1, entry: { levelName: 'Bronze' } });
      }
      return Promise.resolve({ data: [], total: 0, totalXp: 0 });
    });

    renderWithProviders(<UserDetailView userId="usr_1" />);
    expect(screen.getByRole('heading', { name: 'Loading user' })).toBeTruthy();

    resolveProfile({
      id: 'usr_1',
      externalId: 'player_1',
      name: 'Ada Lovelace',
      email: null,
      active: true,
      rankingHidden: false,
      createdAt: '2026-01-01T00:00:00Z',
    });

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Ada Lovelace' })).toBeTruthy()
    );

    cleanup();

    apiJsonMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/users/missing_usr')) {
        throw new Error('Not found');
      }
      if (url.includes('/leaderboard/')) {
        return { rank: 1, totalUsers: 1, entry: { levelName: 'Bronze' } };
      }
      return { data: [], total: 0, totalXp: 0 };
    });

    renderWithProviders(<UserDetailView userId="missing_usr" />);
    await waitFor(() =>
      expect(screen.getByText("This user couldn't be found in this project.")).toBeTruthy()
    );
  });

  it('switches tabs, updates URL tab parameter, and renders lazy tab content', async () => {
    renderWithProviders(<UserDetailView userId="usr_1" />);

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Ada Lovelace' })).toBeTruthy()
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Streaks' }));
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('streaks');
    await waitFor(() => expect(screen.getByText('Daily Login')).toBeTruthy());

    fireEvent.click(screen.getByRole('tab', { name: 'Challenges' }));
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('challenges');
    await waitFor(() => expect(screen.getByText('First 5 Lessons')).toBeTruthy());
  });

  it('adjusts XP via the dialog mutation and updates displayed balance', async () => {
    renderWithProviders(<UserDetailView userId="usr_1" />);

    await waitFor(() => expect(screen.getByText('200')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Give or remove XP/i }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());

    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '75' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Support bonus' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.getByText('Gave 75 XP.')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('275')).toBeTruthy());
  });

  it('toggles Hide from rankings switch and triggers ranking mutation', async () => {
    renderWithProviders(<UserDetailView userId="usr_1" />);

    const toggle = (await screen.findByRole('switch', {
      name: 'Hide from rankings',
    })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);

    fireEvent.click(toggle);

    await waitFor(() =>
      expect(
        screen.getByText('Hidden from every leaderboard. They can still play and earn.')
      ).toBeTruthy()
    );
    expect(apiJsonMock).toHaveBeenCalledWith('/api/projects/prj_1/users/usr_1/ranking', {
      method: 'POST',
      body: JSON.stringify({ hidden: true }),
    });
  });
});
