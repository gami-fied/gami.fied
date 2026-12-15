// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useUrlState } from '../use-url-state';

describe('useUrlState', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/dashboard/events');
  });

  it('reads initial string and finite number values from window.location.search', () => {
    window.history.replaceState(null, '', '/dashboard/events?type=signup&page=3');

    const { result: strHook } = renderHook(() => useUrlState('type', ''));
    const { result: numHook } = renderHook(() => useUrlState('page', 1));

    expect(strHook.current[0]).toBe('signup');
    expect(numHook.current[0]).toBe(3);
  });

  it('ignores non-finite numeric query values and keeps default', () => {
    window.history.replaceState(null, '', '/dashboard/events?page=not-a-number');

    const { result } = renderHook(() => useUrlState('page', 1));
    expect(result.current[0]).toBe(1);
  });

  it('updates URL search params via replaceState and removes defaults or empty strings', () => {
    window.history.replaceState(null, '', '/dashboard/events?project=prj_1');
    const replaceSpy = vi.spyOn(window.history, 'replaceState');

    const { result } = renderHook(() => useUrlState<string>('type', ''));

    act(() => {
      result.current[1]('lesson_completed');
    });
    expect(result.current[0]).toBe('lesson_completed');
    expect(new URLSearchParams(window.location.search).get('type')).toBe('lesson_completed');
    expect(new URLSearchParams(window.location.search).get('project')).toBe('prj_1');
    expect(replaceSpy).toHaveBeenCalled();

    act(() => {
      result.current[1]('');
    });
    expect(result.current[0]).toBe('');
    expect(new URLSearchParams(window.location.search).has('type')).toBe(false);
    expect(new URLSearchParams(window.location.search).get('project')).toBe('prj_1');
  });

  it('supports functional state updates and deletes numeric initial defaults', () => {
    window.history.replaceState(null, '', '/dashboard/audit-logs?page=2');

    const { result } = renderHook(() => useUrlState<number>('page', 1));
    expect(result.current[0]).toBe(2);

    act(() => {
      result.current[1]((prev) => prev + 1);
    });
    expect(result.current[0]).toBe(3);
    expect(new URLSearchParams(window.location.search).get('page')).toBe('3');

    act(() => {
      result.current[1](1);
    });
    expect(result.current[0]).toBe(1);
    expect(new URLSearchParams(window.location.search).has('page')).toBe(false);
  });
});
