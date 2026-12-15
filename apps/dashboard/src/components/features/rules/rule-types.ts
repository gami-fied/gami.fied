import { evaluateRule } from '@gami/rules';
import type { RuleRecord } from '@/hooks/use-rules';
import {
  parseRulesEngineConditions,
  type AggregateCondition,
  type ConditionGroup,
  type VisualCondition,
} from './visual-condition-builder';
import type { VisualAction } from './visual-action-builder';

export interface StoredCondition {
  logic?: unknown;
  aggregate?: AggregateCondition['aggregate'];
  crossing?: boolean;
  field?: string;
  fact?: string;
  operator?: string;
  value?: unknown;
}

export interface StoredConditions {
  all?: StoredCondition[];
  any?: StoredCondition[];
}

export interface StoredAction {
  type?: string;
  amount?: number;
  achievementId?: string;
  achievementKey?: string;
  params?: {
    amount?: number;
    achievementId?: string;
    achievementKey?: string;
    currency?: string;
    [key: string]: unknown;
  };
}

export interface RuleTestResult {
  ruleId?: string;
  ruleName?: string;
  trigger?: string;
  matched?: boolean;
  actions?: StoredAction[];
  [key: string]: unknown;
}

export type RulePresetKey = 'signup' | 'order' | 'streak' | 'spend';

export interface RuleEditorSeed {
  name?: string;
  description?: string;
  trigger?: string;
  matchMode?: 'all' | 'any';
  conditions?: VisualCondition[];
  actions?: VisualAction[];
}

export const DEFAULT_TEST_EVENT_JSON = JSON.stringify(
  {
    type: 'user_signed_up',
    userId: 'usr_101',
    payload: {
      source: 'web',
      plan: 'pro',
      amount: 149.99,
    },
  },
  null,
  2
);

export function createActionObj(
  type = 'award_xp',
  amount = 100,
  achievementId = '',
  achievementKey = '',
  reason = '',
  currency = ''
): VisualAction {
  return {
    id: `act_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    type,
    amount,
    reason,
    achievementId,
    achievementKey,
    currency,
  };
}

export function parseConditionsToVisual(
  conditionsObj: StoredConditions | null | undefined
): { matchMode: 'all' | 'any'; conditions: VisualCondition[] } {
  return parseRulesEngineConditions(conditionsObj as unknown as ConditionGroup | null | undefined);
}

export function parseActionsToVisual(actionsArr: StoredAction[] | null | undefined): VisualAction[] {
  if (!Array.isArray(actionsArr)) {
    return [createActionObj('award_xp', 100)];
  }
  return actionsArr.map((action) => {
    if (action.type === 'award_xp') {
      return createActionObj('award_xp', action.params?.amount || action.amount || 100);
    }
    if (action.type === 'award_achievement') {
      return createActionObj(
        'award_achievement',
        0,
        action.params?.achievementId || action.achievementId || '',
        action.params?.achievementKey || action.achievementKey || ''
      );
    }
    if (action.type === 'award_currency') {
      return createActionObj(
        'award_currency',
        Number(action.params?.amount) || 100,
        '',
        '',
        '',
        String(action.params?.currency ?? '')
      );
    }
    // A plugin action keeps its own parameters as they are.
    if (action.type && action.type.includes('.')) {
      return {
        ...createActionObj(action.type, 0),
        params: (action.params as Record<string, unknown>) ?? {},
      };
    }
    return createActionObj('award_xp', 100);
  });
}

export function buildRulesEngineActions(acts: VisualAction[]): Array<Record<string, unknown>> {
  return acts.map((action) => {
    if (action.type === 'award_xp') {
      return { type: 'award_xp', params: { amount: action.amount || 100 } };
    }
    if (action.type === 'award_achievement') {
      // The engine awards by key; the id lets this page show which achievement it was.
      return {
        type: 'award_achievement',
        params: {
          achievementKey: action.achievementKey || '',
          achievementId: action.achievementId || '',
        },
      };
    }
    if (action.type === 'award_currency') {
      return {
        type: 'award_currency',
        params: { currency: action.currency || '', amount: action.amount || 100 },
      };
    }
    return { type: action.type, params: action.params ?? {} };
  });
}

export const RULE_PRESET_OPTIONS: ReadonlyArray<{ key: RulePresetKey; label: string }> = [
  { key: 'signup', label: 'Signup Bonus (+100 XP)' },
  { key: 'order', label: 'Order Reward (+250 XP)' },
  { key: 'streak', label: '7-day streak (+200 XP)' },
  { key: 'spend', label: 'Spent $100 this month (+500 XP)' },
];

export function getRulePresetSeed(presetKey: RulePresetKey): Required<RuleEditorSeed> {
  const stamp = Date.now();
  switch (presetKey) {
    case 'signup':
      return {
        name: 'Signup XP Bonus',
        trigger: 'user_signed_up',
        description: 'Awards 100 XP when a new user signs up',
        matchMode: 'all',
        conditions: [
          { id: `c_1_${stamp}`, field: 'payload.source', operator: 'equals', value: 'web' },
        ],
        actions: [createActionObj('award_xp', 100)],
      };
    case 'order':
      return {
        name: 'Order Completion Reward',
        trigger: 'order_completed',
        description: 'Awards 250 XP for orders over $50',
        matchMode: 'all',
        conditions: [
          { id: `c_1_${stamp}`, field: 'payload.amount', operator: 'greater_than', value: '50' },
        ],
        actions: [createActionObj('award_xp', 250)],
      };
    case 'streak':
      return {
        name: '7-day streak bonus',
        trigger: 'streak_updated',
        description:
          'Awards 200 XP when someone reaches a 7 day streak. Change the streak key to match yours.',
        matchMode: 'all',
        conditions: [
          { id: `c_1_${stamp}`, field: 'payload.streak', operator: 'equals', value: 'daily_lesson' },
          { id: `c_2_${stamp}`, field: 'payload.current', operator: 'equals', value: '7' },
        ],
        actions: [createActionObj('award_xp', 200)],
      };
    case 'spend':
      return {
        name: 'Big spender',
        trigger: 'purchase',
        description: 'Awards 500 XP once, the moment someone spends $100 in a month',
        matchMode: 'all',
        conditions: [
          {
            id: `c_1_${stamp}`,
            kind: 'total',
            metric: 'sum',
            field: 'payload.amount',
            totalEvent: '',
            window: 'calendar_month',
            operator: 'greater_than_or_equal',
            value: '100',
            crossing: true,
          },
        ],
        actions: [createActionObj('award_xp', 500)],
      };
  }
}

export function describeRuleConditions(conditions: Record<string, unknown> | null | undefined): string | null {
  if (!conditions) return null;
  const typed = conditions as StoredConditions;
  if (Array.isArray(typed.all)) return `${typed.all.length} IF (ALL)`;
  if (Array.isArray(typed.any)) return `${typed.any.length} IF (ANY)`;
  return 'Custom JSON';
}

export function evaluateRulesForSimulation(
  rules: RuleRecord[],
  testEventJson: string
): RuleTestResult[] | { error: string } {
  try {
    const parsedEvent = JSON.parse(testEventJson);
    const activeRules = rules.filter((rule) => rule.enabled);

    return activeRules.map((rule) => {
      const evalResult = evaluateRule(
        {
          trigger: rule.trigger,
          conditions: rule.conditions,
          actions: rule.actions,
        },
        parsedEvent,
        rule.id
      );
      return {
        ruleId: rule.id,
        ruleName: rule.name,
        trigger: rule.trigger,
        ...evalResult,
      };
    });
  } catch (err: unknown) {
    return { error: `Invalid event JSON: ${(err as Error).message}` };
  }
}
