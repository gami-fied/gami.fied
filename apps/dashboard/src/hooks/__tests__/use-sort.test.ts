// @vitest-environment happy-dom
import { renderHook, act } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useSort } from '../use-sort';

interface Row {
  name: string | null | undefined;
  score: number | null;
  active: boolean;
}

describe('useSort', () => {
  const rows: Row[] = [
    { name: 'Item 10', score: 20, active: false },
    { name: null, score: null, active: true },
    { name: 'Item 2', score: 5, active: true },
    { name: '', score: 100, active: false },
    { name: 'Alpha', score: 50, active: true },
  ];

  const columns = {
    name: (r: Row) => r.name,
    score: (r: Row) => r.score,
    active: (r: Row) => r.active,
  };

  it('keeps input order until a column is toggled', () => {
    const { result } = renderHook(() => useSort(rows, columns));

    expect(result.current.sort.key).toBeNull();
    expect(result.current.sort.direction).toBe('ascending');
    expect(result.current.sorted).toBe(rows);
  });

  it('sorts strings naturally ascending then descending while keeping blanks last', () => {
    const { result } = renderHook(() => useSort(rows, columns));

    act(() => {
      result.current.sort.toggle('name');
    });

    expect(result.current.sort.key).toBe('name');
    expect(result.current.sort.direction).toBe('ascending');
    expect(result.current.sorted.map((r) => r.name)).toEqual([
      'Alpha',
      'Item 2',
      'Item 10',
      null,
      '',
    ]);

    act(() => {
      result.current.sort.toggle('name');
    });

    expect(result.current.sort.direction).toBe('descending');
    expect(result.current.sorted.map((r) => r.name)).toEqual([
      'Item 10',
      'Item 2',
      'Alpha',
      null,
      '',
    ]);
  });

  it('resets direction to ascending when switching columns and sorts numbers with nulls last', () => {
    const { result } = renderHook(() => useSort(rows, columns));

    act(() => {
      result.current.sort.toggle('name');
    });
    act(() => {
      result.current.sort.toggle('name');
    });
    expect(result.current.sort.direction).toBe('descending');

    act(() => {
      result.current.sort.toggle('score');
    });

    expect(result.current.sort.key).toBe('score');
    expect(result.current.sort.direction).toBe('ascending');
    expect(result.current.sorted.map((r) => r.score)).toEqual([5, 20, 50, 100, null]);

    act(() => {
      result.current.sort.toggle('score');
    });
    expect(result.current.sorted.map((r) => r.score)).toEqual([100, 50, 20, 5, null]);
  });

  it('sorts boolean columns cleanly', () => {
    const { result } = renderHook(() => useSort(rows, columns));

    act(() => {
      result.current.sort.toggle('active');
    });
    expect(result.current.sorted.map((r) => r.active)).toEqual([false, false, true, true, true]);
  });
});
