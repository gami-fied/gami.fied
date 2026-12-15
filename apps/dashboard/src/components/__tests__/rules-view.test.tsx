// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuleRecord } from '@/hooks/use-rules';
import { jsonResponse, renderWithProviders } from './test-utils';

const apiFetchMock = vi.fn();
const apiJsonMock = vi.fn();

vi.mock('@/lib/api-client', async () => {
  const { QueryClient } = await import('@tanstack/react-query');
  return {
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    apiFetch: (...args: unknown[]) => apiFetchMock(...args),
    apiJson: (...args: unknown[]) => apiJsonMock(...args),
  };
});

vi.mock('next/dynamic', () => ({
  default: (loader: () => Promise<React.ComponentType<any>>) => {
    const Lazy = React.lazy(async () => {
      const mod = await loader();
      return { default: mod };
    });
    return function DynamicMock(props: any) {
      return (
        <React.Suspense fallback={null}>
          <Lazy {...props} />
        </React.Suspense>
      );
    };
  },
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

import { RulesView } from '../features/rules/rules-view';

const SAMPLE_RULES: RuleRecord[] = [
  {
    id: 'rule_1',
    projectId: 'prj_1',
    name: 'Signup Bonus',
    description: 'Gives 100 XP on signup',
    trigger: 'user_signed_up',
    conditions: { all: [{ field: 'payload.plan', operator: 'equals', value: 'pro' }] },
    actions: [{ type: 'award_xp', params: { amount: 100 } }],
    enabled: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'rule_2',
    projectId: 'prj_1',
    name: 'Order Reward',
    description: null,
    trigger: 'order_completed',
    conditions: null,
    actions: [{ type: 'award_xp', params: { amount: 250 } }],
    enabled: false,
    createdAt: '2026-01-02T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
  },
];

describe('RulesView', () => {
  let rulesState: RuleRecord[];

  beforeEach(() => {
    window.history.replaceState(null, '', '/dashboard/rules');
    rulesState = [...SAMPLE_RULES];
    apiFetchMock.mockReset();
    apiJsonMock.mockReset();

    apiJsonMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/projects/prj_1/rules' && !init?.method) {
        return { data: rulesState };
      }
      if (url.startsWith('/api/projects/prj_1/rules/') && init?.method === 'DELETE') {
        const id = url.split('/').pop();
        rulesState = rulesState.filter((r) => r.id !== id);
        return {};
      }
      if (url.startsWith('/api/projects/prj_1/rules/') && init?.method === 'PATCH') {
        return { data: rulesState[0] };
      }
      return { data: [] };
    });

    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/trace')) {
        return jsonResponse({
          data: [
            {
              eventId: 'evt_1',
              occurredAt: '2026-01-05T10:00:00Z',
              matched: true,
              reason: 'Matched plan=pro',
              execution: { status: 'completed', error: null },
            },
          ],
        });
      }
      if (url === '/api/plugins') return jsonResponse({ actions: [] });
      if (url.includes('/achievements')) return jsonResponse({ data: [] });
      if (url.includes('/currencies')) return jsonResponse({ data: [] });
      return jsonResponse({ data: [] });
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the rules table, sorts columns, and opens trace inspection via the search button', async () => {
    renderWithProviders(<RulesView />);

    await waitFor(() => expect(screen.getByText('Signup Bonus')).toBeTruthy());
    expect(screen.getByText('Order Reward')).toBeTruthy();
    expect(screen.getByText('1 IF (ALL)')).toBeTruthy();
    expect(screen.getByText('Always executes')).toBeTruthy();
    expect(screen.getByText('+100 XP')).toBeTruthy();

    // Sort by Rule Name ascending -> "Order Reward" precedes "Signup Bonus"
    fireEvent.click(screen.getByRole('button', { name: /Rule Name/i }));
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows[0]?.textContent).toContain('Order Reward');
    expect(rows[1]?.textContent).toContain('Signup Bonus');

    // Click the trace ("Why did this fire?") search icon button
    const traceButtons = screen.getAllByRole('button', { name: 'Why did this fire?' });
    fireEvent.click(traceButtons[0]!);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /Why did "Order Reward" fire\?/i })).toBeTruthy()
    );
  });

  it('opens the Create Rule dialog and Edit Rule dialog with prefilled values', async () => {
    renderWithProviders(<RulesView />);

    await waitFor(() => expect(screen.getByText('Signup Bonus')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Create Rule/i }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Create Visual Rule' })).toBeTruthy()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const editButtons = screen.getAllByRole('button', { name: 'Edit Rule' });
    fireEvent.click(editButtons[0]!);

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Edit Gamification Rule' })).toBeTruthy()
    );
    const nameInput = screen.getByLabelText('Rule Name *') as HTMLInputElement;
    expect(nameInput.value).toBe('Signup Bonus');
  });

  it('switches to the Rule Simulator tab and evaluates active rules and invalid JSON', async () => {
    renderWithProviders(<RulesView />);

    await waitFor(() => expect(screen.getByText('Signup Bonus')).toBeTruthy());

    fireEvent.click(screen.getByRole('tab', { name: /Rule Simulator/i }));

    const runBtn = screen.getByRole('button', { name: /Execute Step-by-Step Rule Simulation/i });
    fireEvent.click(runBtn);

    expect(screen.getByText('MATCHED')).toBeTruthy();
    expect(screen.getByText('Actions Executed:')).toBeTruthy();

    const jsonArea = screen.getByLabelText('Simulated event payload JSON');
    fireEvent.change(jsonArea, { target: { value: '{broken' } });
    fireEvent.click(runBtn);

    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('opens the delete confirmation dialog and deletes the rule upon confirmation', async () => {
    renderWithProviders(<RulesView />);

    await waitFor(() => expect(screen.getByText('Signup Bonus')).toBeTruthy());

    const deleteButtons = screen.getAllByRole('button', { name: 'Delete Rule' });
    fireEvent.click(deleteButtons[0]!);

    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
    expect(
      screen.getByText(
        'Are you sure you want to delete this rule? Active events will no longer trigger these actions.'
      )
    ).toBeTruthy();

    const confirmBtn = screen
      .getAllByRole('button', { name: 'Delete Rule' })
      .find((btn) => btn.closest('[role="dialog"]'));
    expect(confirmBtn).toBeTruthy();
    fireEvent.click(confirmBtn!);

    await waitFor(() => expect(screen.queryByText('Signup Bonus')).toBeNull());
    expect(apiJsonMock).toHaveBeenCalledWith('/api/projects/prj_1/rules/rule_1', {
      method: 'DELETE',
    });
  });
});
