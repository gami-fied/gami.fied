// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse, renderWithProviders } from './test-utils';

const apiFetchMock = vi.fn();

vi.mock('@/lib/api-client', async () => {
  const { QueryClient } = await import('@tanstack/react-query');
  return {
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    apiFetch: (...args: unknown[]) => apiFetchMock(...args),
  };
});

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

import { queryClient } from '@/lib/api-client';
import { EventsView } from '../features/events/events-view';

const SAMPLE_EVENT = {
  id: 'evt_123',
  projectId: 'prj_1',
  userId: 'usr_101',
  type: 'lesson_completed',
  payload: { lessonId: 'intro' },
  idempotencyKey: null,
  occurredAt: '2026-01-01T12:00:00Z',
  createdAt: '2026-01-01T12:00:00Z',
};

describe('EventsView', () => {
  beforeEach(() => {
    queryClient.clear();
    apiFetchMock.mockReset();
    window.history.replaceState(null, '', '/dashboard/events');

    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/events/dead-letter')) {
        return jsonResponse({ data: [] });
      }
      if (url.includes('/events')) {
        return jsonResponse({ data: [SAMPLE_EVENT] });
      }
      return jsonResponse({ data: [] });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('syncs URL filters on mount, updates URL on input change, and re-fetches on filter changes', async () => {
    window.history.replaceState(null, '', '/dashboard/events?type=lesson_completed&user=usr_101');

    const { unmount } = renderWithProviders(<EventsView />);

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        '/api/projects/prj_1/events?page=1&limit=15&type=lesson_completed&userId=usr_101'
      );
    });

    const typeInput = screen.getByLabelText('Filter by Event Type') as HTMLInputElement;
    const userInput = screen.getByLabelText('Filter by End-User ID') as HTMLInputElement;
    expect(typeInput.value).toBe('lesson_completed');
    expect(userInput.value).toBe('usr_101');

    fireEvent.change(typeInput, { target: { value: 'purchase' } });
    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        '/api/projects/prj_1/events?page=1&limit=15&type=purchase&userId=usr_101'
      );
    });
    expect(new URLSearchParams(window.location.search).get('type')).toBe('purchase');

    // Simulate navigating back to unfiltered URL and remounting (back/forward navigation sync)
    unmount();
    queryClient.clear();
    apiFetchMock.mockClear();
    window.history.replaceState(null, '', '/dashboard/events');

    renderWithProviders(<EventsView />);
    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith('/api/projects/prj_1/events?page=1&limit=15');
    });
    expect((screen.getByLabelText('Filter by Event Type') as HTMLInputElement).value).toBe('');
  });

  it('falls back to document.execCommand copy on non-HTTPS clipboard failure and reports if both fail', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Clipboard requires secure context'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const execCommandMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommandMock,
    });

    renderWithProviders(<EventsView />);
    await waitFor(() => expect(screen.getByText('evt_123')).toBeTruthy());

    const copyBtn = screen.getByTitle('Copy Event ID');
    fireEvent.click(copyBtn);

    await waitFor(() => expect(screen.getByText('Event ID copied')).toBeTruthy());
    expect(execCommandMock).toHaveBeenCalledWith('copy');

    // If execCommand also throws, show helpful manual-copy error toast.
    execCommandMock.mockImplementationOnce(() => {
      throw new Error('execCommand blocked');
    });
    fireEvent.click(copyBtn);
    await waitFor(() => expect(screen.getByText('Copy failed')).toBeTruthy());
  });
});
