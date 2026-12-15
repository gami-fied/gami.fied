import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VisualActionBuilder,
  VisualConditionBuilder,
  buildLogicCondition,
  buildRulesEngineActions,
  buildRulesEngineConditions,
  fitsVisualBuilder,
  parseRulesEngineActions,
  parseRulesEngineConditions,
  typedValue,
  type VisualAction,
  type VisualCondition,
} from '../rules';
import { buildTotalCondition, parseTotalCondition } from '../rules/total-condition';

describe('@gami/ui rules builders', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe('total-condition helpers', () => {
    it('builds and parses aggregate conditions including count without field and crossing=false', () => {
      const sumBuilt = buildTotalCondition({
        id: 'c1',
        kind: 'total',
        metric: 'sum',
        field: ' payload.amount ',
        totalEvent: ' purchase ',
        window: 'last_7d',
        operator: 'greater_than_or_equal',
        value: '250',
        crossing: false,
      });
      expect(sumBuilt).toEqual({
        aggregate: { metric: 'sum', field: 'payload.amount', event: 'purchase', window: 'last_7d' },
        operator: 'greater_than_or_equal',
        value: 250,
        crossing: false,
      });

      const countBuilt = buildTotalCondition({
        id: 'c2',
        kind: 'total',
        metric: 'count',
        field: 'ignored',
        totalEvent: '  ',
        window: 'calendar_day',
        operator: 'equals',
        value: '3',
        crossing: true,
      });
      expect(countBuilt).toEqual({
        aggregate: { metric: 'count', window: 'calendar_day' },
        operator: 'equals',
        value: 3,
      });

      const parsedCount = parseTotalCondition(countBuilt);
      expect(parsedCount).toMatchObject({
        kind: 'total',
        metric: 'count',
        field: 'payload.amount',
        totalEvent: '',
        window: 'calendar_day',
        operator: 'equals',
        value: '3',
        crossing: true,
      });

      const parsedSum = parseTotalCondition(sumBuilt);
      expect(parsedSum.crossing).toBe(false);
      expect(parsedSum.totalEvent).toBe('purchase');
    });
  });

  describe('condition engine conversion helpers', () => {
    it('typedValue parses booleans and canonical numbers while preserving leading-zero strings', () => {
      expect(typedValue('true')).toBe(true);
      expect(typedValue(' false ')).toBe(false);
      expect(typedValue('42')).toBe(42);
      expect(typedValue('007')).toBe('007');
      expect(typedValue('pro')).toBe('pro');
      expect(typedValue('')).toBe('');
    });

    it('buildLogicCondition parses JSON and throws a readable error on invalid JSON', () => {
      expect(
        buildLogicCondition({
          id: 'l1',
          kind: 'logic',
          field: '',
          operator: 'equals',
          value: '{ "==": [1, 1] }',
        })
      ).toEqual({ logic: { '==': [1, 1] } });

      expect(() =>
        buildLogicCondition({
          id: 'l2',
          kind: 'logic',
          field: '',
          operator: 'equals',
          value: '{invalid',
        })
      ).toThrow('An expression condition is not valid JSON.');
    });

    it('fitsVisualBuilder accepts flat all/any groups and rejects nested, not, or mixed groups', () => {
      expect(fitsVisualBuilder(null)).toBe(true);
      expect(fitsVisualBuilder({ all: [{ field: 'payload.x', operator: 'equals', value: 1 }] })).toBe(true);
      expect(fitsVisualBuilder({ any: [{ logic: { '==': [1, 1] } }] })).toBe(true);
      expect(fitsVisualBuilder('bad')).toBe(false);
      expect(fitsVisualBuilder({ not: { field: 'a', operator: 'exists' } })).toBe(false);
      expect(fitsVisualBuilder({ all: [], any: [] })).toBe(false);
      expect(fitsVisualBuilder({ all: [{ any: [] }] })).toBe(false);
    });

    it('round-trips simple, list, exists, total, and logic conditions via build/parse', () => {
      expect(buildRulesEngineConditions('all', [])).toBeNull();
      expect(parseRulesEngineConditions(null)).toEqual({ matchMode: 'all', conditions: [] });

      const built = buildRulesEngineConditions('any', [
        { id: '1', field: ' payload.plan ', operator: 'in', value: 'pro, 100, true' },
        { id: '2', field: 'payload.email', operator: 'exists', value: 'ignored' },
        {
          id: '3',
          kind: 'total',
          metric: 'unique',
          field: 'payload.courseId',
          window: 'all_time',
          operator: 'greater_than',
          value: '5',
          crossing: true,
        },
        { id: '4', kind: 'logic', field: '', operator: 'equals', value: '{"var":"userId"}' },
      ]);

      expect(built).toEqual({
        any: [
          { field: 'payload.plan', operator: 'in', value: ['pro', 100, true] },
          { field: 'payload.email', operator: 'exists' },
          { aggregate: { metric: 'unique', field: 'payload.courseId', window: 'all_time' }, operator: 'greater_than', value: 5 },
          { logic: { var: 'userId' } },
        ],
      });

      const parsed = parseRulesEngineConditions(built);
      expect(parsed.matchMode).toBe('any');
      expect(parsed.conditions).toHaveLength(4);
      expect(parsed.conditions[0]).toMatchObject({ field: 'payload.plan', operator: 'in', value: 'pro, 100, true' });
      expect(parsed.conditions[1]).toMatchObject({ field: 'payload.email', operator: 'exists', value: '' });
      expect(parsed.conditions[2]).toMatchObject({ kind: 'total', metric: 'unique', value: '5' });
      expect(parsed.conditions[3]).toMatchObject({ kind: 'logic', value: '{"var":"userId"}' });

      // Single SimpleCondition fallback
      const single = parseRulesEngineConditions({ field: 'userId', operator: 'equals', value: 'u_1' });
      expect(single.matchMode).toBe('all');
      expect(single.conditions[0]).toMatchObject({ field: 'userId', operator: 'equals', value: 'u_1' });
    });
  });

  describe('VisualConditionBuilder component', () => {
    it('renders empty flat and card states and adds field, total, and logic conditions', () => {
      const onChange = vi.fn();
      const onMatchModeChange = vi.fn();

      const { rerender } = render(
        <VisualConditionBuilder
          variant="flat"
          trigger="lesson.completed"
          matchMode="all"
          onMatchModeChange={onMatchModeChange}
          conditions={[]}
          onChange={onChange}
        />
      );

      expect(screen.getByText('lesson.completed')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Add Condition Filter/ })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
      expect(screen.getByRole('button', { name: /Add Condition Filter/ })).toBeTruthy();

      rerender(
        <VisualConditionBuilder
          variant="card"
          trigger="purchase.completed"
          matchMode="all"
          onMatchModeChange={onMatchModeChange}
          conditions={[]}
          onChange={onChange}
        />
      );
      expect(screen.getByText('purchase.completed')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: /Add Condition Filter/ }));
      expect(onChange).toHaveBeenLastCalledWith([
        expect.objectContaining({ field: 'payload.', operator: 'equals', value: '' }),
      ]);

      fireEvent.click(screen.getByRole('button', { name: /Add total over time/ }));
      expect(onChange).toHaveBeenLastCalledWith([
        expect.objectContaining({ kind: 'total', metric: 'sum', window: 'calendar_month', crossing: true }),
      ]);

      fireEvent.click(screen.getByRole('button', { name: /Add expression/ }));
      expect(onChange).toHaveBeenLastCalledWith([
        expect.objectContaining({ kind: 'logic' }),
      ]);
    });

    it('handles match mode toggle, field/value updates, total count mode, logic JSON validation, and removal', () => {
      const onChange = vi.fn();
      const onMatchModeChange = vi.fn();
      const conditions: VisualCondition[] = [
        { id: 'c_field', field: 'payload.tier', operator: 'equals', value: 'pro' },
        { id: 'c_exists', field: 'payload.ref', operator: 'exists', value: '' },
        {
          id: 'c_total',
          kind: 'total',
          metric: 'count',
          field: 'payload.amount',
          totalEvent: 'quiz.passed',
          window: 'last_7d',
          operator: 'greater_than_or_equal',
          value: '5',
          crossing: true,
        },
        { id: 'c_logic', kind: 'logic', field: '', operator: 'equals', value: '{bad json' },
      ];

      render(
        <VisualConditionBuilder
          matchMode="all"
          onMatchModeChange={onMatchModeChange}
          conditions={conditions}
          onChange={onChange}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: 'Match ANY (OR)' }));
      expect(onMatchModeChange).toHaveBeenCalledWith('any');

      // Only one Comparison value input exists because c_exists hides its value input
      expect(screen.getAllByPlaceholderText('Comparison value...')).toHaveLength(1);

      // Total with metric='count' hides payload field input and shows helper text
      expect(screen.getByText("of this user's events")).toBeTruthy();
      expect(screen.queryByLabelText('Payload field to total')).toBeNull();

      // Logic invalid JSON warning
      expect(screen.getByText('This is not valid JSON yet.')).toBeTruthy();

      // Toggle crossing checkbox
      fireEvent.click(screen.getByRole('checkbox', { name: /Only on the event that gets there/ }));
      expect(onChange).toHaveBeenLastCalledWith(
        expect.arrayContaining([expect.objectContaining({ id: 'c_total', crossing: false })])
      );

      // Remove first condition
      const removeButtons = screen.getAllByRole('button', { name: 'Remove condition' });
      fireEvent.click(removeButtons[0]!);
      expect(onChange).toHaveBeenLastCalledWith(conditions.slice(1));
    });
  });

  describe('action engine helpers & VisualActionBuilder component', () => {
    it('buildRulesEngineActions and parseRulesEngineActions handle all action types', () => {
      expect(parseRulesEngineActions(undefined)).toEqual([]);

      const visual: VisualAction[] = [
        { id: 'a1', type: 'award_xp', amount: 100, reason: 'Win', achievementId: '', achievementKey: '' },
        { id: 'a2', type: 'award_currency', amount: 25, reason: '', achievementId: '', achievementKey: '', currency: 'gems' },
        { id: 'a3', type: 'award_achievement', amount: 0, reason: '', achievementId: 'ach_1', achievementKey: 'hero' },
        { id: 'a4', type: 'slack.notify', amount: 0, reason: '', achievementId: '', achievementKey: '', params: { channel: '#wins' } },
      ];

      const built = buildRulesEngineActions(visual);
      expect(built).toEqual([
        { type: 'award_xp', params: { amount: 100, reason: 'Win' } },
        { type: 'award_currency', params: { currency: 'gems', amount: 25 } },
        { type: 'award_achievement', params: { achievementKey: 'hero', achievementId: 'ach_1' } },
        { type: 'slack.notify', params: { channel: '#wins' } },
      ]);

      const parsed = parseRulesEngineActions([
        ...built,
        { type: 'award_achievement', params: { key: 'legacy_key' } },
      ]);
      expect(parsed).toHaveLength(5);
      expect(parsed[0]).toMatchObject({ type: 'award_xp', amount: 100, reason: 'Win' });
      expect(parsed[1]).toMatchObject({ type: 'award_currency', currency: 'gems', amount: 25 });
      expect(parsed[2]).toMatchObject({ type: 'award_achievement', achievementId: 'ach_1', achievementKey: 'hero' });
      expect(parsed[3]).toMatchObject({ type: 'slack.notify', params: { channel: '#wins' } });
      expect(parsed[4]).toMatchObject({ type: 'award_achievement', achievementKey: 'legacy_key' });
    });

    it('renders empty warning, adds, edits, reorders, and removes actions including plugin & automatic badges', () => {
      const onChange = vi.fn();
      const achievements = [
        { id: 'ach_1', key: 'first_step', name: 'First Step', automatic: true },
      ];

      const { rerender } = render(
        <VisualActionBuilder
          actions={[]}
          onChange={onChange}
          achievements={achievements}
          currencies={[]}
          noCurrenciesHint="Create a currency first"
          noAchievementsHint="Create an achievement first"
        />
      );

      expect(screen.getByText('Every rule requires at least one action to execute.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Add Action' }));
      expect(onChange).toHaveBeenLastCalledWith([
        expect.objectContaining({
          type: 'award_xp',
          amount: 100,
          reason: 'Rule reward',
          achievementId: 'ach_1',
          achievementKey: 'first_step',
        }),
      ]);

      const actions: VisualAction[] = [
        { id: 'act_1', type: 'award_xp', amount: 50, reason: 'Quiz', achievementId: '', achievementKey: '' },
        { id: 'act_2', type: 'award_currency', amount: 10, reason: '', achievementId: '', achievementKey: '', currency: '' },
        { id: 'act_3', type: 'award_achievement', amount: 0, reason: '', achievementId: '', achievementKey: 'first_step' },
        { id: 'act_4', type: 'discord.send', amount: 0, reason: '', achievementId: '', achievementKey: '', params: { msg: 'hi' } },
      ];

      rerender(
        <VisualActionBuilder
          variant="flat"
          actions={actions}
          onChange={onChange}
          achievements={achievements}
          currencies={[]}
          pluginActions={[{ type: 'discord.send', label: 'Discord Send', description: 'Post message' }]}
          noCurrenciesHint="Create a currency first"
        />
      );

      expect(screen.getByText('Then')).toBeTruthy();
      expect(screen.getByText('Create a currency first')).toBeTruthy();
      expect(screen.getByText(/is already earned automatically/)).toBeTruthy();

      // Update XP amount
      fireEvent.change(screen.getByLabelText('XP Amount'), { target: { value: '200' } });
      expect(onChange).toHaveBeenLastCalledWith(
        expect.arrayContaining([expect.objectContaining({ id: 'act_1', amount: 200 })])
      );

      // Plugin JSON params: invalid JSON does not emit params update, valid JSON does
      onChange.mockClear();
      const jsonBox = screen.getByLabelText('Parameters (JSON)');
      fireEvent.change(jsonBox, { target: { value: '{not json' } });
      expect(onChange).not.toHaveBeenCalled();

      fireEvent.change(jsonBox, { target: { value: '{"msg":"updated"}' } });
      expect(onChange).toHaveBeenLastCalledWith(
        expect.arrayContaining([expect.objectContaining({ id: 'act_4', params: { msg: 'updated' } })])
      );

      // Reorder: Move up disabled on first, Move down disabled on last
      const moveUpBtns = screen.getAllByRole('button', { name: 'Move up' }) as HTMLButtonElement[];
      const moveDownBtns = screen.getAllByRole('button', { name: 'Move down' }) as HTMLButtonElement[];
      expect(moveUpBtns[0]!.disabled).toBe(true);
      expect(moveDownBtns[3]!.disabled).toBe(true);

      fireEvent.click(moveDownBtns[0]!);
      expect(onChange).toHaveBeenLastCalledWith([actions[1], actions[0], actions[2], actions[3]]);

      // Remove second action
      const removeBtns = screen.getAllByRole('button', { name: 'Remove action' });
      fireEvent.click(removeBtns[1]!);
      expect(onChange).toHaveBeenLastCalledWith([actions[0], actions[2], actions[3]]);
    });
  });
});
