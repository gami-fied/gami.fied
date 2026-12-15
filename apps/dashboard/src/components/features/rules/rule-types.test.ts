import { describe, expect, it } from 'vitest';
import {
  buildRulesEngineActions,
  describeRuleConditions,
  evaluateRulesForSimulation,
  getRulePresetSeed,
  parseActionsToVisual,
} from './rule-types';
import type { RuleRecord } from '../../../hooks/use-rules';

describe('rule-types helpers', () => {
  it('describes rule conditions consistently', () => {
    expect(describeRuleConditions(null)).toBeNull();
    expect(describeRuleConditions({ all: [{}, {}] })).toBe('2 IF (ALL)');
    expect(describeRuleConditions({ any: [{}] })).toBe('1 IF (ANY)');
    expect(describeRuleConditions({ custom: true })).toBe('Custom JSON');
  });

  it('converts stored actions to visual actions and back', () => {
    const visual = parseActionsToVisual([
      { type: 'award_xp', params: { amount: 250 } },
      { type: 'award_achievement', params: { achievementId: 'ach_1', achievementKey: 'first_win' } },
      { type: 'award_currency', params: { currency: 'coins', amount: 50 } },
      { type: 'slack.notify', params: { channel: '#wins' } },
    ]);

    expect(visual).toHaveLength(4);
    expect(buildRulesEngineActions(visual)).toEqual([
      { type: 'award_xp', params: { amount: 250 } },
      { type: 'award_achievement', params: { achievementKey: 'first_win', achievementId: 'ach_1' } },
      { type: 'award_currency', params: { currency: 'coins', amount: 50 } },
      { type: 'slack.notify', params: { channel: '#wins' } },
    ]);
  });

  it('provides expected defaults for presets', () => {
    const streak = getRulePresetSeed('streak');
    expect(streak.trigger).toBe('streak_updated');
    expect(streak.conditions).toHaveLength(2);
    expect(streak.actions[0]?.amount).toBe(200);

    const spend = getRulePresetSeed('spend');
    expect(spend.trigger).toBe('purchase');
    expect(spend.conditions[0]).toMatchObject({ kind: 'total', window: 'calendar_month', crossing: true });
  });

  it('simulates only enabled rules and reports invalid JSON', () => {
    const rules: RuleRecord[] = [
      {
        id: 'rule_1',
        projectId: 'prj_1',
        name: 'Signup Bonus',
        description: null,
        trigger: 'user_signed_up',
        conditions: { all: [{ field: 'payload.source', operator: 'equals', value: 'web' }] },
        actions: [{ type: 'award_xp', params: { amount: 100 } }],
        enabled: true,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'rule_2',
        projectId: 'prj_1',
        name: 'Disabled Rule',
        description: null,
        trigger: 'user_signed_up',
        conditions: null,
        actions: [{ type: 'award_xp', params: { amount: 50 } }],
        enabled: false,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    const invalid = evaluateRulesForSimulation(rules, '{not-json');
    expect(invalid).toHaveProperty('error');

    const results = evaluateRulesForSimulation(
      rules,
      JSON.stringify({ type: 'user_signed_up', userId: 'u_1', payload: { source: 'web' } })
    );
    expect(Array.isArray(results)).toBe(true);
    if (Array.isArray(results)) {
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ ruleId: 'rule_1', matched: true });
    }
  });
});
