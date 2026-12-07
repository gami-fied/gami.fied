import { aggregateKey, compareAggregate, isAggregateCondition } from './aggregates.js';
import { applyLogic, truthy } from './logic.js';
import { AggregateValues, Condition, ConditionGroup, EventData, LogicCondition, SimpleCondition } from './types.js';

export function isLogicCondition(cond: Condition): cond is LogicCondition {
  return typeof cond === 'object' && cond !== null && 'logic' in cond;
}

/** What a logic condition can read. Dates become ISO text so they compare as strings. */
export function logicDataFor(eventData: EventData): Record<string, unknown> {
  const occurredAt = eventData.occurredAt instanceof Date ? eventData.occurredAt.toISOString() : eventData.occurredAt;
  return { type: eventData.type, userId: eventData.userId ?? null, occurredAt, payload: eventData.payload ?? {} };
}

/** The rule builder saves lists as text, so "5" in a list has to match the number 5. */
function listIncludes(list: unknown[], value: unknown): boolean {
  return list.some(
    (item) =>
      item === value ||
      (typeof value === 'number' && typeof item === 'string' && item.trim() === String(value))
  );
}

const FORBIDDEN_PATH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function resolveFieldPath(obj: Record<string, unknown>, path: string): unknown {
  if (!path || typeof path !== 'string') return undefined;

  const parts = path.split('.');
  let current: unknown = obj;

  for (const part of parts) {
    if (
      FORBIDDEN_PATH_KEYS.has(part) ||
      current === null ||
      current === undefined ||
      typeof current !== 'object' ||
      !Object.prototype.hasOwnProperty.call(current, part)
    ) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }

  return current;
}

function isSimpleCondition(cond: Condition): cond is SimpleCondition {
  return typeof (cond as SimpleCondition).field === 'string';
}

function evaluateSimpleCondition(cond: SimpleCondition, eventData: EventData): boolean {
  const actualValue = resolveFieldPath(eventData as unknown as Record<string, unknown>, cond.field);
  const targetValue = cond.value;

  switch (cond.operator) {
    case 'equals':
      return actualValue === targetValue;

    case 'not_equals':
      return actualValue !== targetValue;

    case 'exists':
      return actualValue !== undefined && actualValue !== null;

    case 'not_exists':
      return actualValue === undefined || actualValue === null;

    case 'greater_than':
      if (typeof actualValue === 'number' && typeof targetValue === 'number') {
        return actualValue > targetValue;
      }
      return false;

    case 'greater_than_or_equal':
      if (typeof actualValue === 'number' && typeof targetValue === 'number') {
        return actualValue >= targetValue;
      }
      return false;

    case 'less_than':
      if (typeof actualValue === 'number' && typeof targetValue === 'number') {
        return actualValue < targetValue;
      }
      return false;

    case 'less_than_or_equal':
      if (typeof actualValue === 'number' && typeof targetValue === 'number') {
        return actualValue <= targetValue;
      }
      return false;

    case 'contains':
      if (typeof actualValue === 'string' && typeof targetValue === 'string') {
        return actualValue.includes(targetValue);
      }
      if (Array.isArray(actualValue)) {
        return actualValue.includes(targetValue);
      }
      return false;

    case 'starts_with':
      if (typeof actualValue === 'string' && typeof targetValue === 'string') {
        return actualValue.startsWith(targetValue);
      }
      return false;

    case 'ends_with':
      if (typeof actualValue === 'string' && typeof targetValue === 'string') {
        return actualValue.endsWith(targetValue);
      }
      return false;

    case 'in':
      if (Array.isArray(targetValue)) {
        return listIncludes(targetValue, actualValue);
      }
      return false;

    case 'not_in':
      if (Array.isArray(targetValue)) {
        return !listIncludes(targetValue, actualValue);
      }
      return false;

    default:
      return false;
  }
}

export function evaluateConditionTree(
  cond: Condition,
  eventData: EventData,
  aggregates: AggregateValues = {}
): boolean {
  if (isAggregateCondition(cond)) {
    const found = aggregates[aggregateKey(cond.aggregate, eventData.type)];
    // Without a computed value the condition cannot hold, so a rule never fires on a guess.
    if (!found) return false;
    const holds = compareAggregate(cond.operator, found.value, cond.value);
    if (cond.crossing === false) return holds;
    return holds && !compareAggregate(cond.operator, found.previous, cond.value);
  }

  if (isLogicCondition(cond)) {
    return truthy(applyLogic(cond.logic, logicDataFor(eventData)));
  }

  if (isSimpleCondition(cond)) {
    return evaluateSimpleCondition(cond, eventData);
  }

  const group = cond as ConditionGroup;

  if (group.all) {
    for (const child of group.all) {
      if (!evaluateConditionTree(child, eventData, aggregates)) {
        return false;
      }
    }
  }

  if (group.any) {
    let anyMatched = false;
    for (const child of group.any) {
      if (evaluateConditionTree(child, eventData, aggregates)) {
        anyMatched = true;
        break;
      }
    }
    if (!anyMatched) return false;
  }

  if (group.not) {
    if (evaluateConditionTree(group.not, eventData, aggregates)) {
      return false;
    }
  }

  return true;
}
