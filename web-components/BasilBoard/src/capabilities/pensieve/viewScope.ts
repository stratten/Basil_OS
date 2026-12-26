import { describeFieldFilter } from './fieldFilterMatch';
import type { GraphViewSpec } from './pensieveApi';
import { formatEntityType, formatWorkState } from './pensieveFormat';

/** The parts of a view's spec that decide which items are in it. When the assistant changes any of them, the user sees a removable chip for each. */
export type ScopeField =
  | 'focus_entity_id'
  | 'filter_linked_entity_ids'
  | 'search_query'
  | 'entity_types'
  | 'work_states'
  | 'hide_finished'
  | 'active_within_days'
  | 'field_filters'
  | 'attribute_filters'
  | 'waiting_on_user_only'
  | 'decision_pending_only'
  | 'min_priority'
  | 'min_severity'
  | 'include_archived_tasks';

export interface ScopeChip {
  key: ScopeField;
  label: string;
}

const SCOPE_FIELDS: readonly ScopeField[] = [
  'focus_entity_id',
  'filter_linked_entity_ids',
  'search_query',
  'entity_types',
  'work_states',
  'hide_finished',
  'active_within_days',
  'field_filters',
  'attribute_filters',
  'waiting_on_user_only',
  'decision_pending_only',
  'min_priority',
  'min_severity',
  'include_archived_tasks',
];

function normalizedValue(spec: GraphViewSpec, key: ScopeField): string {
  const value = spec[key];
  if (value === null || value === undefined || value === false || value === '') return '';
  if (Array.isArray(value)) {
    if (value.length === 0) return '';
    // A list of conditions keeps its own order and shape, so two different conditions never compare equal.
    if (value.some((item) => typeof item === 'object' && item !== null)) return JSON.stringify(value);
    return JSON.stringify([...value].map(String).sort());
  }
  return JSON.stringify(value);
}

function chipLabel(spec: GraphViewSpec, key: ScopeField, nameForEntityId: (id: string) => string): string {
  switch (key) {
    case 'focus_entity_id':
      return `Focused on ${nameForEntityId(String(spec.focus_entity_id))}`;
    case 'filter_linked_entity_ids':
      return `Linked to ${(spec.filter_linked_entity_ids ?? []).map(nameForEntityId).join(', ')}`;
    case 'search_query':
      return `Search: "${spec.search_query}"`;
    case 'entity_types':
      return `Types: ${(spec.entity_types ?? []).map(formatEntityType).join(', ')}`;
    case 'work_states':
      return `States: ${(spec.work_states ?? []).map(formatWorkState).join(', ')}`;
    case 'hide_finished':
      return 'Hiding finished items';
    case 'active_within_days': {
      const days = Number(spec.active_within_days);
      return days === 1 ? 'Active in the last day' : `Active in the last ${days} days`;
    }
    case 'field_filters':
      return (spec.field_filters ?? []).map((filter) => describeFieldFilter(filter)).join('; ');
    case 'attribute_filters':
      return (spec.attribute_filters ?? []).map((filter) => describeFieldFilter({ ...filter, field: `attr:${filter.key}` })).join('; ');
    case 'waiting_on_user_only':
      return 'Only items waiting on you';
    case 'decision_pending_only':
      return 'Only items with an open decision';
    case 'min_priority':
      return `Priority ${Number(spec.min_priority)} or above`;
    case 'min_severity':
      return `Severity ${Number(spec.min_severity)} or above`;
    case 'include_archived_tasks':
      return 'Including archived tasks';
  }
}

/** One chip for every scope field where the assistant's spec differs from the view the user chose. */
export function steeredScopeChips(
  base: GraphViewSpec,
  steered: GraphViewSpec | null,
  nameForEntityId: (id: string) => string,
): ScopeChip[] {
  if (!steered) return [];
  const chips: ScopeChip[] = [];
  for (const key of SCOPE_FIELDS) {
    if (normalizedValue(base, key) === normalizedValue(steered, key)) continue;
    // A field the assistant cleared leaves nothing to show or remove.
    if (normalizedValue(steered, key) === '') continue;
    chips.push({ key, label: chipLabel(steered, key, nameForEntityId) });
  }
  return chips;
}

/** The assistant's spec with one scope field put back to what the user's chosen view had. */
export function restoreScopeField(steered: GraphViewSpec, base: GraphViewSpec, key: ScopeField): GraphViewSpec {
  const next: GraphViewSpec = { ...steered };
  switch (key) {
    case 'focus_entity_id':
      next.focus_entity_id = base.focus_entity_id ?? null;
      next.max_hops = base.max_hops;
      break;
    case 'filter_linked_entity_ids':
      next.filter_linked_entity_ids = base.filter_linked_entity_ids ?? [];
      next.filter_linked_max_hops = base.filter_linked_max_hops;
      break;
    case 'search_query':
      next.search_query = base.search_query ?? null;
      break;
    case 'entity_types':
      next.entity_types = base.entity_types;
      break;
    case 'work_states':
      next.work_states = base.work_states ?? null;
      break;
    case 'hide_finished':
      next.hide_finished = base.hide_finished ?? false;
      break;
    case 'active_within_days':
      next.active_within_days = base.active_within_days ?? null;
      break;
    case 'field_filters':
      next.field_filters = base.field_filters ?? [];
      break;
    case 'attribute_filters':
      next.attribute_filters = base.attribute_filters ?? [];
      break;
    case 'waiting_on_user_only':
      next.waiting_on_user_only = base.waiting_on_user_only ?? false;
      break;
    case 'decision_pending_only':
      next.decision_pending_only = base.decision_pending_only ?? false;
      break;
    case 'min_priority':
      next.min_priority = base.min_priority ?? null;
      break;
    case 'min_severity':
      next.min_severity = base.min_severity ?? null;
      break;
    case 'include_archived_tasks':
      next.include_archived_tasks = base.include_archived_tasks ?? false;
      break;
  }
  return next;
}
