// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse, renderWithProviders } from './test-utils';

const apiFetchMock = vi.fn();

vi.mock('@/lib/api-client', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

vi.mock('@/hooks/use-public-api-url', () => ({
  usePublicApiUrl: () => 'https://api.example.test',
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

import { QuickStart } from '../features/overview/quick-start';

describe('QuickStart', () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    cleanup();
  });

  it('toggles scope presets, applies a template, and switches across all 5 snippet tabs', async () => {
    const onChange = vi.fn();
    const onDone = vi.fn();

    apiFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/achievements') && !init?.method) return jsonResponse({ data: [] });
      if (url.endsWith('/achievements') && init?.method === 'POST') return jsonResponse({ id: 'ach_1' }, 201);
      if (url.endsWith('/rules') && !init?.method) return jsonResponse({ data: [] });
      if (url.endsWith('/rules') && init?.method === 'POST') return jsonResponse({ id: 'rule_1' }, 201);
      if (url.endsWith('/api-keys') && init?.method === 'POST') {
        return jsonResponse({ rawSecret: 'gami_live_secret_123' }, 201);
      }
      return jsonResponse({});
    });

    renderWithProviders(<QuickStart projectId="prj_1" onChange={onChange} onDone={onDone} />);

    const eventsRadio = screen.getByRole('radio', { name: /Events only/i }) as HTMLInputElement;
    const starterRadio = screen.getByRole('radio', { name: /Starter full-stack/i }) as HTMLInputElement;
    expect(eventsRadio.checked).toBe(true);
    expect(starterRadio.checked).toBe(false);

    fireEvent.click(starterRadio);
    expect(starterRadio.checked).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Learning app/i }));

    await waitFor(() => {
      expect(screen.getByText('gami_live_secret_123')).toBeTruthy();
    });
    expect(onChange).toHaveBeenCalledTimes(1);

    const keyPost = apiFetchMock.mock.calls.find(
      ([u, init]) => String(u).endsWith('/api-keys') && init?.method === 'POST'
    );
    expect(JSON.parse(String(keyPost![1].body))).toEqual({
      name: 'Quick start',
      scopes: ['events:write', 'levels:read', 'users:write'],
    });
    expect(screen.getByText('(events:write, levels:read, users:write)')).toBeTruthy();

    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([
      'TypeScript SDK',
      'cURL',
      'Node.js',
      'Python',
      'Next.js / React',
    ]);

    const codeText = () => document.querySelector('pre code')?.textContent ?? '';
    expect(codeText()).toContain("import { Gami } from '@gami.fied/sdk'");
    expect(codeText()).toContain("apiKey: 'gami_live_secret_123'");
    expect(codeText()).toContain("baseUrl: 'https://api.example.test'");

    fireEvent.click(screen.getByRole('tab', { name: 'cURL' }));
    expect(codeText()).toContain('curl -X POST https://api.example.test/v1/events');
    expect(codeText()).toContain('x-api-key: gami_live_secret_123');

    fireEvent.click(screen.getByRole('tab', { name: 'Node.js' }));
    expect(codeText()).toContain("await fetch('https://api.example.test/v1/events'");

    fireEvent.click(screen.getByRole('tab', { name: 'Python' }));
    expect(codeText()).toContain('import requests');

    fireEvent.click(screen.getByRole('tab', { name: 'Next.js / React' }));
    expect(codeText()).toContain('gami.endUserTokens.create');
    expect(codeText()).toContain('<GamiProvider');
  });

  it('copies API key via navigator.clipboard and falls back to execCommand for snippet copy', async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Not HTTPS'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    // happy-dom may not define document.execCommand initially, so define it cleanly
    const execCommandMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommandMock,
    });

    apiFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api-keys') && init?.method === 'POST') {
        return jsonResponse({ rawSecret: 'gami_live_copy_key' }, 201);
      }
      if (!init?.method) return jsonResponse({ data: [] });
      return jsonResponse({ id: 'ok' }, 201);
    });

    renderWithProviders(<QuickStart projectId="prj_1" onChange={vi.fn()} onDone={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Fitness/i }));
    await waitFor(() => expect(screen.getByText('gami_live_copy_key')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /Copy API key/i }));
    await waitFor(() => expect(screen.getByText('API key copied')).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith('gami_live_copy_key');

    fireEvent.click(screen.getByRole('button', { name: /Copy snippet/i }));
    await waitFor(() => expect(screen.getByText('Snippet copied')).toBeTruthy());
    expect(execCommandMock).toHaveBeenCalledWith('copy');
  });

  it('handles 409 Conflict idempotently and supports retrying after a partial failure', async () => {
    const onChange = vi.fn();
    let apiKeyAttempts = 0;

    apiFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/achievements') && !init?.method) {
        return jsonResponse({ data: [] });
      }
      if (url.endsWith('/achievements') && init?.method === 'POST') {
        return jsonResponse({ message: 'Already exists' }, 409);
      }
      if (url.endsWith('/rules') && !init?.method) {
        return jsonResponse({ data: [] });
      }
      if (url.endsWith('/rules') && init?.method === 'POST') {
        return jsonResponse({ message: 'Rule already exists' }, 409);
      }
      if (url.endsWith('/api-keys') && init?.method === 'POST') {
        apiKeyAttempts += 1;
        if (apiKeyAttempts === 1) {
          return jsonResponse({ message: 'Temporary key store error' }, 500);
        }
        return jsonResponse({ rawSecret: 'gami_live_retry_ok' }, 201);
      }
      return jsonResponse({});
    });

    renderWithProviders(<QuickStart projectId="prj_1" onChange={onChange} onDone={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Community/i }));
    await waitFor(() => expect(screen.getByText('Could not set up the project')).toBeTruthy());
    expect(screen.getByText('Temporary key store error')).toBeTruthy();

    // Retry the same template: 409s are ignored and key creation succeeds cleanly.
    fireEvent.click(screen.getByRole('button', { name: /Community/i }));
    await waitFor(() => expect(screen.getByText('gami_live_retry_ok')).toBeTruthy());
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('polls test event XP until credited and completes via Finish button', async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const onDone = vi.fn();
    let xpReads = 0;

    apiFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api-keys') && init?.method === 'POST') {
        return jsonResponse({ rawSecret: 'gami_live_poll' }, 201);
      }
      if (url.endsWith('/events/test') && init?.method === 'POST') {
        return jsonResponse({ id: 'evt_1' }, 202);
      }
      if (url.endsWith('/users/quick_start_user/xp')) {
        xpReads += 1;
        return jsonResponse({ totalXp: xpReads >= 3 ? 50 : 0 });
      }
      if (!init?.method) return jsonResponse({ data: [] });
      return jsonResponse({}, 201);
    });

    renderWithProviders(<QuickStart projectId="prj_1" onChange={onChange} onDone={onDone} />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Learning app/i }));
    });
    expect(screen.getByRole('button', { name: /Send test event/i })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Send test event/i }));
    });

    // Advance two 2000ms poll ticks so xpReads hits 3 (50 XP).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('quick_start_user now has 50 XP');

    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('shows Delivery Health link (/dashboard/system) when polling times out after 15 attempts', async () => {
    vi.useFakeTimers();

    apiFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api-keys') && init?.method === 'POST') {
        return jsonResponse({ rawSecret: 'gami_live_timeout' }, 201);
      }
      if (url.endsWith('/events/test') && init?.method === 'POST') {
        return jsonResponse({ id: 'evt_1' }, 202);
      }
      if (url.endsWith('/users/quick_start_user/xp')) {
        return jsonResponse({ totalXp: 0 });
      }
      if (!init?.method) return jsonResponse({ data: [] });
      return jsonResponse({}, 201);
    });

    renderWithProviders(<QuickStart projectId="prj_1" onChange={vi.fn()} onDone={vi.fn()} />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Learning app/i }));
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Send test event/i }));
    });

    for (let i = 0; i < 15; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
    }

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('No XP after 30 seconds');
    const link = screen.getByRole('link', { name: 'Delivery Health' });
    expect(link.getAttribute('href')).toBe('/dashboard/system');
  });
});
