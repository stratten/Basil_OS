import { describe, expect, it } from 'vitest';
import type { GraphViewSpec } from '../pensieveApi';
import { restoreScopeField, steeredScopeChips } from '../viewScope';

function spec(overrides: Partial<GraphViewSpec> = {}): GraphViewSpec {
  return { title: 'All Open Work', layout: 'grouped_cards', entity_types: ['agent_task', 'todo'], group_by_mode: 'entity_type', ...overrides };
}

const nameFor = (id: string) => (id === 'miriam' ? 'Miriam Alvarez' : id);

describe('viewScope', () => {
  it('returns no chips when nothing was steered', () => {
    expect(steeredScopeChips(spec(), null, nameFor)).toEqual([]);
    expect(steeredScopeChips(spec(), spec(), nameFor)).toEqual([]);
  });

  it('describes each scope field the assistant changed', () => {
    const chips = steeredScopeChips(
      spec(),
      spec({
        focus_entity_id: 'miriam',
        search_query: 'invoice',
        entity_types: ['todo'],
        work_states: ['waiting_user'],
        hide_finished: true,
        active_within_days: 4,
        waiting_on_user_only: true,
        include_archived_tasks: true,
        filter_linked_entity_ids: ['x1'],
      }),
      nameFor,
    );
    expect(chips.map((chip) => chip.label)).toEqual([
      'Focused on Miriam Alvarez',
      'Linked to x1',
      'Search: "invoice"',
      'Types: To-Do',
      'States: Waiting on you',
      'Hiding finished items',
      'Active in the last 4 days',
      'Only items waiting on you',
      'Including archived tasks',
    ]);
    expect(chips.map((chip) => chip.key)).toEqual([
      'focus_entity_id',
      'filter_linked_entity_ids',
      'search_query',
      'entity_types',
      'work_states',
      'hide_finished',
      'active_within_days',
      'waiting_on_user_only',
      'include_archived_tasks',
    ]);
  });

  it('ignores field order and layout-only changes', () => {
    const chips = steeredScopeChips(spec(), spec({ entity_types: ['todo', 'agent_task'], layout: 'table' }), nameFor);
    expect(chips).toEqual([]);
  });

  it('restores one field to the base view and leaves the rest', () => {
    const steered = spec({ focus_entity_id: 'miriam', max_hops: 2, search_query: 'invoice' });
    const restored = restoreScopeField(steered, spec(), 'focus_entity_id');
    expect(restored.focus_entity_id).toBeNull();
    expect(restored.search_query).toBe('invoice');
    expect(steeredScopeChips(spec(), restored, nameFor).map((chip) => chip.key)).toEqual(['search_query']);
  });

  it('shows a chip for the field conditions the assistant applied, so a date filter is never invisible', () => {
    const steered = spec({
      field_filters: [{ field: 'activity', op: 'older_than_days', value: 60 }, { field: 'priority', op: 'gte', value: 3 }],
      attribute_filters: [{ key: 'region', op: 'in', value: ['emea'] }],
    });
    const chips = steeredScopeChips(spec(), steered, nameFor);
    expect(chips.map((chip) => chip.label)).toEqual([
      'Last activity: nothing newer than 60 days ago; Priority 3 or above',
      'region is emea',
    ]);
    expect(steeredScopeChips(steered, steered, nameFor)).toEqual([]);
    const different = spec({ field_filters: [{ field: 'activity', op: 'older_than_days', value: 30 }] });
    expect(steeredScopeChips(steered, different, nameFor).map((chip) => chip.key)).toEqual(['field_filters']);
  });

  it('puts the field conditions back to the chosen view when their chip is removed', () => {
    const base = spec({ field_filters: [{ field: 'name', op: 'contains', value: 'a' }] });
    const steered = spec({ field_filters: [{ field: 'activity', op: 'older_than_days', value: 60 }], attribute_filters: [{ key: 'region', op: 'eq', value: 'emea' }] });
    expect(restoreScopeField(steered, base, 'field_filters').field_filters).toEqual(base.field_filters);
    expect(restoreScopeField(steered, base, 'attribute_filters').attribute_filters).toEqual([]);
  });
});
