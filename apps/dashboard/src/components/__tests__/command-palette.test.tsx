// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPEN_SEARCH_EVENT } from '@/lib/navigation';
import { jsonResponse, renderWithProviders } from './test-utils';

const pushMock = vi.fn();
const apiFetchMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn() }),
}));

vi.mock('@/lib/api-client', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

const stableProject = { id: 'prj_1', organizationId: 'org_1', name: 'Main App', slug: 'main-app' };
const stablePermissions = {
  role: 'owner',
  roleLabel: 'Owner',
  isPlatformAdmin: false,
  isAdminOrOwner: true,
};
const stableIsOn = () => true;

vi.mock('../features/context/dashboard-context', () => ({
  useDashboard: () => ({
    selectedProject: stableProject,
  }),
}));

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => stablePermissions,
}));

vi.mock('@/hooks/use-project-features', () => ({
  useProjectFeatures: () => ({
    data: null,
    isOn: stableIsOn,
  }),
}));

import { CommandPalette } from '../layout/command-palette';

describe('CommandPalette', () => {
  beforeEach(() => {
    pushMock.mockReset();
    apiFetchMock.mockReset();
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/rules')) {
        return jsonResponse({ data: [{ id: 'rule_42', name: 'Daily Streak Bonus' }] });
      }
      if (url.endsWith('/achievements')) {
        return jsonResponse({ data: [{ id: 'ach_1', name: 'Streak Master' }] });
      }
      if (url.endsWith('/rewards')) {
        return jsonResponse({ data: [{ id: 'rew_1', name: 'VIP Sticker' }] });
      }
      if (url.includes('/users?search=')) {
        const search = new URL(url, 'http://localhost').searchParams.get('search')?.toLowerCase() ?? '';
        const allUsers = [{ id: 'usr_9', externalId: 'ext_9', name: 'Grace Hopper' }];
        return jsonResponse({
          users: allUsers.filter((u) => 'streak'.includes(search) || u.name.toLowerCase().includes(search)),
        });
      }
      return jsonResponse({ data: [] });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('opens on OPEN_SEARCH_EVENT and closes on Escape', async () => {
    renderWithProviders(<CommandPalette />);
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() => {
      window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
    });

    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
    expect(
      screen.getByLabelText('Search pages, actions, rules and users')
    ).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('toggles via Ctrl+K / Cmd+K shortcut', async () => {
    renderWithProviders(<CommandPalette />);

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('filters pages, actions, loaded entities, and debounced users by search query', async () => {
    vi.useFakeTimers();
    renderWithProviders(<CommandPalette />);

    await act(async () => {
      window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
    });
    expect(screen.getByRole('dialog')).toBeTruthy();

    // Flush initial Promise.all for rules/achievements/rewards
    await act(async () => {
      await Promise.resolve();
    });

    const input = screen.getByLabelText('Search pages, actions, rules and users');

    await act(async () => {
      fireEvent.change(input, { target: { value: 'Streak' } });
      await vi.advanceTimersByTimeAsync(250);
      await Promise.resolve();
    });

    expect(screen.getByRole('button', { name: /Daily Streak Bonus/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Streak Master/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Grace Hopper/i })).toBeTruthy();

    await act(async () => {
      fireEvent.change(input, { target: { value: 'zzzz_no_match_zzzz' } });
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(screen.getByText('Nothing matches that search.')).toBeTruthy();
  });

  it('navigates highlighted results with ArrowDown / ArrowUp and submits with Enter', async () => {
    renderWithProviders(<CommandPalette />);

    act(() => {
      window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
    });
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());

    const input = screen.getByLabelText('Search pages, actions, rules and users');
    fireEvent.change(input, { target: { value: 'rule' } });

    const createRuleBtn = screen.getByRole('button', { name: /Create rule/i });
    const rulesPageBtn = screen.getByRole('button', { name: /^Rules$/i });
    expect(createRuleBtn.className).toContain('bg-zinc-800');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(rulesPageBtn.className).toContain('bg-zinc-800');

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(createRuleBtn.className).toContain('bg-zinc-800');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(pushMock).toHaveBeenCalledWith('/dashboard/rules');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
