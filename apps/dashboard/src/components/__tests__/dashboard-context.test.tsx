// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React, { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse } from './test-utils';

const apiFetchMock = vi.fn();
const replaceMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: replaceMock, push: vi.fn() }),
  usePathname: () => '/dashboard/settings',
}));

vi.mock('@/lib/api-client', async () => {
  const { QueryClient } = await import('@tanstack/react-query');
  return {
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    apiFetch: (...args: unknown[]) => apiFetchMock(...args),
  };
});

const stableSession = { data: { user: { id: 'user_1' } }, isPending: false, error: null };

vi.mock('@/lib/auth-client', () => ({
  authClient: {
    useSession: () => stableSession,
    signOut: vi.fn(),
  },
}));

import { DashboardProvider, useDashboard } from '../features/context/dashboard-context';

function Probe() {
  const { selectedOrg, selectedProject, fetchOrganizations } = useDashboard();
  const prevProjectRef = useRef(selectedProject);
  const sameProjectRef = prevProjectRef.current === selectedProject;
  prevProjectRef.current = selectedProject;

  return (
    <div>
      <span data-testid="org-name">{selectedOrg?.name ?? ''}</span>
      <span data-testid="env">{selectedProject?.environment ?? ''}</span>
      <span data-testid="promotes-to">{selectedProject?.promotesToProjectId ?? ''}</span>
      <span data-testid="same-ref">{String(sameProjectRef)}</span>
      <button type="button" onClick={() => void fetchOrganizations()}>
        Refresh
      </button>
    </div>
  );
}

describe('DashboardProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '/dashboard/settings');
    apiFetchMock.mockReset();
    replaceMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('refreshes selectedProject and selectedOrg when fields change, while preserving unchanged references', async () => {
    let bootstrapCall = 0;
    apiFetchMock.mockImplementation(async (url: string) => {
      if (!url.startsWith('/api/bootstrap')) return jsonResponse({});
      bootstrapCall += 1;
      if (bootstrapCall <= 2) {
        return jsonResponse({
          organizations: [{ id: 'org_1', name: 'Acme', slug: 'acme', role: 'owner' }],
          organizationId: 'org_1',
          projects: [
            {
              id: 'prj_1',
              organizationId: 'org_1',
              name: 'Staging App',
              slug: 'staging-app',
              environment: 'development',
              promotesToProjectId: null,
            },
          ],
          isPlatformAdmin: false,
        });
      }
      return jsonResponse({
        organizations: [{ id: 'org_1', name: 'Acme Updated', slug: 'acme', role: 'owner' }],
        organizationId: 'org_1',
        projects: [
          {
            id: 'prj_1',
            organizationId: 'org_1',
            name: 'Staging App',
            slug: 'staging-app',
            environment: 'staging',
            promotesToProjectId: 'prj_prod',
          },
        ],
        isPlatformAdmin: false,
      });
    });

    render(
      <DashboardProvider>
        <Probe />
      </DashboardProvider>
    );

    await waitFor(() => expect(screen.getByTestId('env').textContent).toBe('development'));
    expect(screen.getByTestId('org-name').textContent).toBe('Acme');
    expect(screen.getByTestId('promotes-to').textContent).toBe('');

    // Unchanged payload preserves object reference on re-fetch
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    });
    await waitFor(() => expect(bootstrapCall).toBe(2));
    expect(screen.getByTestId('env').textContent).toBe('development');

    // Changed fields update selectedOrg and selectedProject immediately without page reload
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    });
    await waitFor(() => expect(screen.getByTestId('env').textContent).toBe('staging'));
    expect(screen.getByTestId('promotes-to').textContent).toBe('prj_prod');
    expect(screen.getByTestId('org-name').textContent).toBe('Acme Updated');
    expect(screen.getByTestId('same-ref').textContent).toBe('false');
  });
});
