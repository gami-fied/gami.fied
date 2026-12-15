// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import React, { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse, renderWithProviders } from './test-utils';

const apiFetchMock = vi.fn();

// Reactive in-memory URL store so router.replace updates useSearchParams() like Next.js App Router.
let currentLocation = '/dashboard/analytics';
const listeners = new Set<() => void>();

function setTestLocation(nextUrl: string) {
  currentLocation = nextUrl;
  listeners.forEach((fn) => fn());
}

function getTestLocation() {
  return currentLocation;
}

function subscribeLocation(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

vi.mock('next/navigation', () => ({
  usePathname: () => {
    const loc = useSyncExternalStore(subscribeLocation, getTestLocation, getTestLocation);
    return loc.split('?')[0] ?? '/dashboard/analytics';
  },
  useSearchParams: () => {
    const loc = useSyncExternalStore(subscribeLocation, getTestLocation, getTestLocation);
    const query = loc.includes('?') ? loc.slice(loc.indexOf('?') + 1) : '';
    return new URLSearchParams(query);
  },
  useRouter: () => ({
    replace: (url: string) => {
      setTestLocation(url);
    },
    push: (url: string) => {
      setTestLocation(url);
    },
  }),
}));

vi.mock('@/lib/api-client', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

vi.mock('@/components/features/context/dashboard-context', () => ({
  useDashboard: () => ({
    selectedProject: { id: 'prj_1', organizationId: 'org_1', name: 'Main App', slug: 'main-app' },
  }),
}));

import AnalyticsPage from '../../app/(dashboard)/dashboard/analytics/page';

describe('AnalyticsPage', () => {
  beforeEach(() => {
    setTestLocation('/dashboard/analytics');
    apiFetchMock.mockReset();
    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/analytics/overview')) {
        return jsonResponse({
          totalUsers: 120,
          activeUsers: 45,
          eventsProcessed: 980,
          xpAwarded: 5000,
          achievementsUnlocked: 30,
          challengesCompleted: 12,
        });
      }
      if (url.includes('/analytics/users')) {
        return jsonResponse({ totalUsers: 120, newUsers: 10, activeUsers: 45, userGrowthOverTime: [] });
      }
      if (url.includes('/analytics/events')) {
        return jsonResponse({ topEventTypes: [{ type: 'lesson_completed', count: 400 }] });
      }
      if (url.includes('/analytics/gamification')) {
        return jsonResponse({
          totalXpAwarded: 5000,
          avgXpPerUser: 111,
          challenges: { completionRatePercent: 65 },
          topAchievements: [],
          topTriggeredRules: [],
        });
      }
      if (url.includes('/analytics/notifications')) {
        return jsonResponse({ inAppNotificationsGenerated: 15, outbox: { completed: 10, failed: 1 } });
      }
      if (url.includes('/analytics/integrations')) {
        return jsonResponse({ webhooks: { delivered: 20, failed: 0 }, integrations: { delivered: 5, failed: 0 } });
      }
      return jsonResponse({});
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('supports accessible <Tabs> keyboard navigation and persists tab in URL params', async () => {
    renderWithProviders(<AnalyticsPage />);

    await waitFor(() => expect(screen.getByText('Total End Users')).toBeTruthy());

    const overviewTab = screen.getByRole('tab', { name: 'Overview' });
    overviewTab.focus();
    fireEvent.keyDown(overviewTab, { key: 'ArrowRight' });

    await waitFor(() => {
      expect(new URLSearchParams(currentLocation.split('?')[1]).get('tab')).toBe('users');
    });
    const usersTab = screen.getByRole('tab', { name: 'User Growth' });
    expect(usersTab.getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(usersTab, { key: 'End' });
    await waitFor(() => {
      expect(new URLSearchParams(currentLocation.split('?')[1]).get('tab')).toBe('delivery');
    });

    const deliveryTab = screen.getByRole('tab', { name: 'Delivery & Integrations' });
    fireEvent.keyDown(deliveryTab, { key: 'Home' });
    await waitFor(() => {
      expect(new URLSearchParams(currentLocation.split('?')[1]).get('tab')).toBe('overview');
    });
  });

  it('guards custom range from fetching until both startDate and endDate are entered', async () => {
    renderWithProviders(<AnalyticsPage />);

    await waitFor(() => expect(screen.getByText('Total End Users')).toBeTruthy());
    apiFetchMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'CUSTOM' }));

    expect(
      screen.getByText(
        'Choose both a start date and an end date, then click Apply to load custom-range analytics.'
      )
    ).toBeTruthy();
    const applyBtn = screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
    expect(apiFetchMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-01' } });
    expect(applyBtn.disabled).toBe(true);
    expect(apiFetchMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-01-31' } });
    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        '/api/projects/prj_1/analytics/overview?range=custom&startDate=2026-01-01&endDate=2026-01-31',
        { credentials: 'include' }
      );
    });
  });

  it('exports CSV via authenticated apiFetch Blob download and displays toast feedback', async () => {
    const createObjectUrl = vi.fn().mockReturnValue('blob:mock-csv-url');
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrl });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    apiFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/analytics/export')) {
        return new Response('user,xp\nu_1,100\n', {
          status: 200,
          headers: {
            'content-type': 'text/csv',
            'content-disposition': 'attachment; filename="project-export.csv"',
          },
        });
      }
      return jsonResponse({});
    });

    renderWithProviders(<AnalyticsPage />);
    await waitFor(() => expect(screen.getByText('Total End Users')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Export/i }));
    fireEvent.click(screen.getByRole('button', { name: /Full Report \(All Metrics\)/i }));

    await waitFor(() => expect(screen.getByText('CSV exported')).toBeTruthy());
    expect(screen.getByText('Downloaded project-export.csv')).toBeTruthy();
    expect(apiFetchMock).toHaveBeenCalledWith(
      '/api/projects/prj_1/analytics/export?range=7d&type=all',
      { credentials: 'include' }
    );
    expect(createObjectUrl).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
  });

  it('renders an error alert banner with working Retry button on fetch failure', async () => {
    let fail = true;
    apiFetchMock.mockImplementation(async (url: string) => {
      if (fail) {
        return jsonResponse({ message: 'Analytics temporarily unavailable' }, 500);
      }
      if (url.includes('/analytics/overview')) {
        return jsonResponse({ totalUsers: 42 });
      }
      return jsonResponse({});
    });

    renderWithProviders(<AnalyticsPage />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Analytics temporarily unavailable');

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByText('42')).toBeTruthy();
  });
});
