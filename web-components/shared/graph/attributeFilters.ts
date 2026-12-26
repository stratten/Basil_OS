import { conditionRequests, describeCondition, normalizeCondition, opChoice, type ConditionKind, type ConditionOp, type FilterCondition } from './attributeFilterConditions';
import type { AttributeDefinition } from './types';

/** One picked value, with the text to show for it. An entity_ref value is an entity id, so its label is the entity's name. */
export interface AttributeFilterValue {
  value: string;
  label: string;
}

/** What the owner chose for one field in a Filters dialog: some values, a rule such as "more than 3", "No value", or a mix. The labels are kept with the choice so a chip can name it without another lookup. */
export interface AttributeFilterSelection {
  key: string;
  label: string;
  values: AttributeFilterValue[];
  includeMissing: boolean;
  /** A rule on a number, date, or text field. Absent while none is set. */
  condition?: FilterCondition;
}

/** The form a backend filter takes. `in` with `include_missing` matches the picked values and also items where the field is not set. The comparison ops take one value as text, which the backend reads as the field's type. */
export interface AttributeFilterRequest {
  key: string;
  op: 'in' | 'missing' | 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains';
  value?: string[] | string;
  include_missing?: boolean;
}

export const NO_VALUE_LABEL = 'No value';

export function isActiveSelection(selection: AttributeFilterSelection): boolean {
  return selection.values.length > 0 || selection.includeMissing || selection.condition !== undefined;
}

export function countActiveSelections(selections: readonly AttributeFilterSelection[]): number {
  return selections.filter(isActiveSelection).length;
}

/** The backend filters for the selections that narrow anything. Picked values become `in`, a rule becomes one comparison (two for a range), and "No value" alone becomes `missing`. "No value" travels with every filter of the field, so a rule or a pick still reads as "this, or nothing set". `now` is what the relative date rules count back from. */
export function toAttributeFilterRequests(selections: readonly AttributeFilterSelection[], now: Date = new Date()): AttributeFilterRequest[] {
  const requests: AttributeFilterRequest[] = [];
  for (const selection of selections) {
    const withMissing = selection.includeMissing ? { include_missing: true } : {};
    if (selection.values.length > 0) {
      requests.push({ key: selection.key, op: 'in', value: selection.values.map((item) => item.value), ...withMissing });
    }
    if (selection.condition) {
      for (const comparison of conditionRequests(selection.condition, now)) {
        requests.push({ key: selection.key, op: comparison.op, value: comparison.value, ...withMissing });
      }
    }
    if (selection.values.length === 0 && !selection.condition && selection.includeMissing) {
      requests.push({ key: selection.key, op: 'missing' });
    }
  }
  return requests;
}

/** "Region: emea, apac, No value" or "Decisions: is at least 3", the text of a filter chip. */
export function describeSelection(selection: AttributeFilterSelection): string {
  const parts = selection.values.map((item) => item.label);
  if (selection.condition) parts.push(describeCondition(selection.condition));
  if (selection.includeMissing) parts.push(NO_VALUE_LABEL);
  return `${selection.label}: ${parts.join(', ')}`;
}

function withSelection(
  selections: readonly AttributeFilterSelection[],
  field: { key: string; label: string },
  change: (current: AttributeFilterSelection) => AttributeFilterSelection,
): AttributeFilterSelection[] {
  const current: AttributeFilterSelection = selections.find((item) => item.key === field.key) ?? { key: field.key, label: field.label, values: [], includeMissing: false };
  const next = change(current);
  const others = selections.filter((item) => item.key !== field.key);
  // A selection with nothing picked is dropped, so it neither counts as an active filter nor shows a chip.
  return isActiveSelection(next) ? [...others, next] : others;
}

export function toggleSelectionValue(
  selections: readonly AttributeFilterSelection[],
  field: { key: string; label: string },
  value: AttributeFilterValue,
): AttributeFilterSelection[] {
  return withSelection(selections, field, (current) => ({
    ...current,
    values: current.values.some((item) => item.value === value.value)
      ? current.values.filter((item) => item.value !== value.value)
      : [...current.values, value],
  }));
}

export function toggleSelectionMissing(
  selections: readonly AttributeFilterSelection[],
  field: { key: string; label: string },
): AttributeFilterSelection[] {
  return withSelection(selections, field, (current) => ({ ...current, includeMissing: !current.includeMissing }));
}

/** Sets the rule on a field, or clears it when `condition` is null or still unfinished, so a half-typed number never narrows anything. */
export function setSelectionCondition(
  selections: readonly AttributeFilterSelection[],
  field: { key: string; label: string },
  condition: FilterCondition | null,
): AttributeFilterSelection[] {
  const ready = condition ? normalizeCondition(condition) : null;
  return withSelection(selections, field, (current) => {
    const { condition: _previous, ...rest } = current;
    return ready ? { ...rest, condition: ready } : rest;
  });
}

export function removeSelection(selections: readonly AttributeFilterSelection[], key: string): AttributeFilterSelection[] {
  return selections.filter((item) => item.key !== key);
}

/** The fields to offer as filters: those whose `ui_filterable` flag is not off, one per key, leaving out JSON fields, which have no useful values to pick from. Fields keep the order they came in. */
export function filterableDefinitions<T extends Pick<AttributeDefinition, 'key' | 'value_type' | 'ui_filterable'>>(definitions: readonly T[] | undefined): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const definition of definitions ?? []) {
    if (definition.ui_filterable === false || definition.value_type === 'json' || seen.has(definition.key)) continue;
    seen.add(definition.key);
    out.push(definition);
  }
  return out;
}

function sanitizeCondition(raw: unknown): FilterCondition | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const entry = raw as Record<string, unknown>;
  if (entry.kind !== 'number' && entry.kind !== 'date' && entry.kind !== 'text') return null;
  if (typeof entry.op !== 'string' || typeof entry.value !== 'string') return null;
  const kind: ConditionKind = entry.kind;
  if (!opChoice(kind, entry.op as ConditionOp)) return null;
  return normalizeCondition({ kind, op: entry.op as ConditionOp, value: entry.value, ...(typeof entry.value2 === 'string' ? { value2: entry.value2 } : {}) });
}

/** Turns anything read from storage into valid selections, dropping what it does not recognize. */
export function sanitizeSelections(raw: unknown): AttributeFilterSelection[] {
  if (!Array.isArray(raw)) return [];
  const out: AttributeFilterSelection[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.key !== 'string' || entry.key === '') continue;
    const values: AttributeFilterValue[] = [];
    if (Array.isArray(entry.values)) {
      for (const candidate of entry.values) {
        if (typeof candidate !== 'object' || candidate === null) continue;
        const pair = candidate as Record<string, unknown>;
        if (typeof pair.value === 'string' && typeof pair.label === 'string') values.push({ value: pair.value, label: pair.label });
      }
    }
    const condition = sanitizeCondition(entry.condition);
    const selection: AttributeFilterSelection = {
      key: entry.key,
      label: typeof entry.label === 'string' && entry.label ? entry.label : entry.key,
      values,
      includeMissing: entry.includeMissing === true,
      ...(condition ? { condition } : {}),
    };
    if (isActiveSelection(selection) && !out.some((existing) => existing.key === selection.key)) out.push(selection);
  }
  return out;
}
