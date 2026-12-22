import { describe, expect, it } from 'vitest';
import type { GraphViewSpec } from '../pensieveApi';
import { restoreScopeField, steeredScopeChips } from '../viewScope';

const BASE: GraphViewSpec = { title: 'Base', layout: 'grouped_cards', entity_types: ['checklist_item'], group_by_mode: 'entity_type' };
const name = (id: string) => id;

describe('threshold scope chips', () => {
  it('shows a chip for each threshold and decision filter the assistant adds', () => {
    const chips = steeredScopeChips(
      BASE,
      { ...BASE, min_priority: 3, min_severity: 2, decision_pending_only: true },
      name,
    );
    expect(chips.map((chip) => chip.label)).toEqual([
      'Only items with an open decision',
      'Priority 3 or above',
      'Severity 2 or above',
    ]);
  });

  it('shows no chip when the assistant matches the view or clears the filter', () => {
    expect(steeredScopeChips({ ...BASE, min_priority: 3 }, { ...BASE, min_priority: 3 }, name)).toEqual([]);
    expect(steeredScopeChips({ ...BASE, min_priority: 3 }, { ...BASE, min_priority: null }, name)).toEqual([]);
  });

  it('puts a removed chip back to the view\'s own value', () => {
    const steered: GraphViewSpec = { ...BASE, min_priority: 3, min_severity: 2, decision_pending_only: true };
    expect(restoreScopeField(steered, BASE, 'min_priority').min_priority).toBeNull();
    expect(restoreScopeField(steered, BASE, 'min_severity').min_severity).toBeNull();
    expect(restoreScopeField(steered, BASE, 'decision_pending_only').decision_pending_only).toBe(false);
    expect(restoreScopeField(steered, { ...BASE, min_priority: 1 }, 'min_priority').min_priority).toBe(1);
  });
});
