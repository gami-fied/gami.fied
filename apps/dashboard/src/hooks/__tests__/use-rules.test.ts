// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiJsonMock = vi.fn();

vi.mock('@/lib/api-client', () => ({
  apiJson: (...args: unknown[]) => apiJsonMock(...args),
}));

import { ruleKeys, useRules, type RuleRecord } from '../use-rules';

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return React.createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

const sampleRule = (overrides: Partial<RuleRecord> = {}): RuleRecord => ({
  id: 'rule_1',
  projectId: 'prj_1',
  name: 'Signup Bonus',
  description: null,
  trigger: 'user_signed_up',
  conditions: null,
  actions: [{ type: 'award_xp', params: { amount: 100 } }],
  enabled: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});

describe('useRules', () => {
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
    const { result } = renderHook(() => useRules(null), {
      wrapper: createWrapper(queryClient),
    });

    expect(result.current.rules).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(apiJsonMock).not.toHaveBeenCalled();
  });

  it('fetches rules for the project and surfaces query errors', async () => {
    apiJsonMock.mockRejectedValueOnce(new Error('Rules fetch failed'));

    const { result } = renderHook(() => useRules('prj_1'), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.error).toBe('Rules fetch failed'));
    expect(apiJsonMock).toHaveBeenCalledWith('/api/projects/prj_1/rules');
  });

  it('creates rules and invalidates the list query', async () => {
    const initial = [sampleRule()];
    const created = sampleRule({ id: 'rule_2', name: 'Order Bonus', trigger: 'order_completed' });

    apiJsonMock
      .mockResolvedValueOnce({ data: initial })
      .mockResolvedValueOnce({ data: created, warnings: ['Check threshold'] })
      .mockResolvedValueOnce({ data: [...initial, created] });

    const { result } = renderHook(() => useRules('prj_1'), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.rules).toHaveLength(1));

    await act(async () => {
      const res = await result.current.createRule({
        name: 'Order Bonus',
        trigger: 'order_completed',
        actions: [{ type: 'award_xp', params: { amount: 50 } }],
      });
      expect(res?.warnings).toEqual(['Check threshold']);
    });

    await waitFor(() => expect(result.current.rules).toHaveLength(2));
    expect(apiJsonMock).toHaveBeenCalledWith(
      '/api/projects/prj_1/rules',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('optimistically updates a rule and rolls back if PATCH fails', async () => {
    const initial = [sampleRule({ enabled: true })];
    let rejectPatch!: (err: Error) => void;

    apiJsonMock
      .mockResolvedValueOnce({ data: initial })
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectPatch = reject;
          })
      )
      .mockResolvedValueOnce({ data: initial });

    const { result } = renderHook(() => useRules('prj_1'), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.rules[0]?.enabled).toBe(true));

    let caught: unknown;
    let pendingPromise!: Promise<unknown>;
    act(() => {
      pendingPromise = result.current.updateRule('rule_1', { enabled: false }).catch((err) => {
        caught = err;
      });
    });

    await waitFor(() => {
      expect(queryClient.getQueryData<RuleRecord[]>(ruleKeys.list('prj_1'))?.[0]?.enabled).toBe(false);
    });

    await act(async () => {
      rejectPatch(new Error('Patch failed'));
      await pendingPromise;
    });

    expect((caught as Error).message).toBe('Patch failed');
    await waitFor(() => {
      expect(queryClient.getQueryData<RuleRecord[]>(ruleKeys.list('prj_1'))?.[0]?.enabled).toBe(true);
    });
  });

  it('optimistically deletes a rule and rolls back if DELETE fails', async () => {
    const initial = [sampleRule({ id: 'rule_1' }), sampleRule({ id: 'rule_2', name: 'Second' })];
    let rejectDelete!: (err: Error) => void;

    apiJsonMock
      .mockResolvedValueOnce({ data: initial })
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectDelete = reject;
          })
      )
      .mockResolvedValueOnce({ data: initial });

    const { result } = renderHook(() => useRules('prj_1'), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.rules).toHaveLength(2));

    let pendingPromise!: Promise<unknown>;
    act(() => {
      pendingPromise = result.current.deleteRule('rule_1').catch(() => undefined);
    });

    await waitFor(() => {
      expect(queryClient.getQueryData<RuleRecord[]>(ruleKeys.list('prj_1'))).toHaveLength(1);
    });

    await act(async () => {
      rejectDelete(new Error('Delete failed'));
      await pendingPromise;
    });

    await waitFor(() => {
      expect(queryClient.getQueryData<RuleRecord[]>(ruleKeys.list('prj_1'))).toHaveLength(2);
    });
  });

  it('supports saveDraft, discardDraft, and previewRule endpoints', async () => {
    apiJsonMock
      .mockResolvedValueOnce({ data: [sampleRule()] })
      .mockResolvedValueOnce({ data: sampleRule() })
      .mockResolvedValueOnce({ data: [sampleRule()] })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ data: [sampleRule()] })
      .mockResolvedValueOnce({ matched: true });

    const { result } = renderHook(() => useRules('prj_1'), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => expect(result.current.rules).toHaveLength(1));

    await act(async () => {
      await result.current.saveDraft('rule_1', {
        name: 'Draft Name',
        description: '',
        trigger: 'user_signed_up',
        conditions: null,
        actions: [],
      });
    });

    expect(apiJsonMock).toHaveBeenCalledWith(
      '/api/projects/prj_1/rules/rule_1/draft',
      expect.objectContaining({ method: 'PUT' })
    );

    await act(async () => {
      await result.current.discardDraft('rule_1');
    });

    expect(apiJsonMock).toHaveBeenCalledWith('/api/projects/prj_1/rules/rule_1/draft', {
      method: 'DELETE',
    });

    await act(async () => {
      const preview = await result.current.previewRule({ trigger: 'a' }, { type: 'a' });
      expect(preview).toEqual({ matched: true });
    });

    expect(apiJsonMock).toHaveBeenCalledWith(
      '/api/projects/prj_1/rules/preview',
      expect.objectContaining({ method: 'POST' })
    );
  });
});
