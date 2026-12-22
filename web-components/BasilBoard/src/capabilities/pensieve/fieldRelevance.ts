import type { SortableField } from './pensieveApi';
import type { HighlightCondition } from './viewFilters';

/** True when the control for a field should be offered. Unknown fields (a result that has not loaded or an older backend) offer everything. */
export function hasSortableField(fields: readonly SortableField[] | undefined, key: string): boolean {
  if (!fields) return true;
  return fields.some((field) => field.key === key);
}

const FIELD_FOR_CONDITION: Partial<Record<HighlightCondition, string>> = {
  priority_gte: 'priority',
  severity_gte: 'severity',
  overdue: 'due',
};

/** A highlight condition is relevant when the field it reads has a value on something in view. Conditions that read no field are always relevant. */
export function isHighlightConditionRelevant(condition: HighlightCondition, fields: readonly SortableField[] | undefined): boolean {
  const key = FIELD_FOR_CONDITION[condition];
  return key === undefined || hasSortableField(fields, key);
}
