import { beforeEach, describe, expect, it } from 'vitest';
import type { GraphViewSpec } from '../pensieveApi';
import {
  EMPTY_USER_CONTROLS,
  EMPTY_USER_SCOPE,
  FADED_OPACITY,
  applyUserHighlights,
  applyUserScope,
  countActiveFilters,
  loadUserViewControls,
  newHighlightDraft,
  renderRuleFromDraft,
  sanitizeUserViewControls,
  saveUserViewControls,
  type HighlightRuleDraft,
} from '../viewFilters';

const BASE: GraphViewSpec = {
  title: 'Base',
  layout: 'constellation_3d',
  entity_types: ['checklist_item'],
  group_by_mode: 'entity_type',
  work_states: ['open'],
  active_within_days: 30,
};

function draft(overrides: Partial<HighlightRuleDraft> = {}): HighlightRuleDraft {
  return { id: 'h1', condition: 'priority_gte', threshold: 3, ring: 'soft', color: null, fade: false, ...overrides };
}

describe('applyUserScope', () => {
  it('returns the same spec object when no filter is set', () => {
    expect(applyUserScope(BASE, EMPTY_USER_SCOPE)).toBe(BASE);
  });

  it('lays every set filter over the spec without touching the original', () => {
    const next = applyUserScope(BASE, {
      workStates: ['waiting_user', 'in_progress'],
      waitingOnUserOnly: true,
      decisionPendingOnly: true,
      minPriority: 3,
      minSeverity: 2,
      activeWithinDays: 7,
      keepFinishedOnOpenTasks: false,
      attributeFilters: [],
    });
    expect(next).toMatchObject({
      work_states: ['waiting_user', 'in_progress'],
      waiting_on_user_only: true,
      decision_pending_only: true,
      min_priority: 3,
      min_severity: 2,
      active_within_days: 7,
    });
    expect(BASE.work_states).toEqual(['open']);
    expect(BASE.active_within_days).toBe(30);
  });

  it('leaves the view\'s own values alone for filters the user did not set', () => {
    const next = applyUserScope(BASE, { ...EMPTY_USER_SCOPE, minPriority: 4 });
    expect(next.work_states).toEqual(['open']);
    expect(next.active_within_days).toBe(30);
    expect(next.min_priority).toBe(4);
  });

  it('adds the field filters after the view\'s own and counts each field once', () => {
    const scope = {
      ...EMPTY_USER_SCOPE,
      attributeFilters: [
        { key: 'region', label: 'Region', values: [{ value: 'emea', label: 'EMEA' }], includeMissing: true },
        { key: 'project', label: 'Project', values: [], includeMissing: true },
      ],
    };
    const withOwn: GraphViewSpec = { ...BASE, attribute_filters: [{ key: 'stage', op: 'eq', value: 'draft' }] };
    expect(applyUserScope(withOwn, scope).attribute_filters).toEqual([
      { key: 'stage', op: 'eq', value: 'draft' },
      { key: 'region', op: 'in', value: ['emea'], include_missing: true },
      { key: 'project', op: 'missing' },
    ]);
    expect(withOwn.attribute_filters).toHaveLength(1);
    expect(countActiveFilters(scope)).toBe(2);
  });

  it('sends a rule on a field as comparisons the view query understands, and keeps it across a reload', () => {
    const decisions = { key: 'decisions', label: 'Decisions', values: [], includeMissing: false, condition: { kind: 'number' as const, op: 'between' as const, value: '2', value2: '5' } };
    const scope = { ...EMPTY_USER_SCOPE, attributeFilters: [decisions] };
    expect(applyUserScope(BASE, scope).attribute_filters).toEqual([
      { key: 'decisions', op: 'gte', value: '2' },
      { key: 'decisions', op: 'lte', value: '5' },
    ]);
    expect(countActiveFilters(scope)).toBe(1);
    saveUserViewControls({ scope, highlights: [] });
    expect(loadUserViewControls().scope.attributeFilters).toEqual([decisions]);
  });

  it('counts each filter once', () => {
    expect(countActiveFilters(EMPTY_USER_SCOPE)).toBe(0);
    expect(countActiveFilters({ ...EMPTY_USER_SCOPE, workStates: ['open', 'done'], minPriority: 1 })).toBe(2);
  });
});

describe('highlight rules', () => {
  it('builds a ring rule with the matching predicate and a late priority', () => {
    const rule = renderRuleFromDraft(draft({ threshold: 3 }), 2);
    expect(rule).toEqual({
      id: 'user:h1',
      label: 'Priority 3 or above',
      priority: 1002,
      when: { priority_gte: 3 },
      style: { glow: 'soft' },
    });
  });

  it('leaves the glow out when the ring is none so it cannot erase another rule\'s ring', () => {
    const rule = renderRuleFromDraft(draft({ condition: 'decision_pending', ring: 'none', color: 'danger' }), 0);
    expect(rule?.style).toEqual({ color: 'danger' });
    expect(rule?.style).not.toHaveProperty('glow');
  });

  it('adds the faded opacity when asked to fade', () => {
    const rule = renderRuleFromDraft(draft({ condition: 'overdue', ring: 'none', fade: true }), 0);
    expect(rule?.style).toEqual({ opacity: FADED_OPACITY });
    expect(rule?.when).toEqual({ overdue: true });
  });

  it('drops a rule that styles nothing', () => {
    expect(renderRuleFromDraft(draft({ ring: 'none' }), 0)).toBeNull();
  });

  it('appends user rules after the spec\'s own rules and returns the same spec when there are none', () => {
    const withRules: GraphViewSpec = { ...BASE, render_rules: [{ id: 'assistant', priority: 1, style: { glow: 'pulse' } }] };
    const next = applyUserHighlights(withRules, [draft({ id: 'a' }), draft({ id: 'b', ring: 'none' })]);
    expect(next.render_rules?.map((rule) => rule.id)).toEqual(['assistant', 'user:a']);
    expect(applyUserHighlights(BASE, [])).toBe(BASE);
    expect(applyUserHighlights(BASE, [draft({ ring: 'none' })])).toBe(BASE);
  });

  it('gives every new draft a distinct id', () => {
    expect(newHighlightDraft().id).not.toBe(newHighlightDraft().id);
  });
});

describe('stored controls', () => {
  beforeEach(() => window.localStorage.clear());

  it('round-trips through storage', () => {
    const controls = {
      scope: { ...EMPTY_USER_SCOPE, workStates: ['open'], minPriority: 3, activeWithinDays: 7 },
      highlights: [draft({ color: 'warning', fade: true })],
    };
    saveUserViewControls(controls);
    expect(loadUserViewControls()).toEqual(controls);
  });

  it('removes the entry when everything is cleared', () => {
    saveUserViewControls({ scope: { ...EMPTY_USER_SCOPE, minPriority: 3 }, highlights: [] });
    saveUserViewControls(EMPTY_USER_CONTROLS);
    expect(window.localStorage.length).toBe(0);
  });

  it('keeps field choices through storage and drops malformed ones', () => {
    const attributeFilters = [{ key: 'region', label: 'Region', values: [{ value: 'emea', label: 'EMEA' }], includeMissing: false }];
    saveUserViewControls({ scope: { ...EMPTY_USER_SCOPE, attributeFilters }, highlights: [] });
    expect(loadUserViewControls().scope.attributeFilters).toEqual(attributeFilters);
    expect(sanitizeUserViewControls({ scope: { attributeFilters: [{ key: 'x', values: 'nope' }, 4] } }).scope.attributeFilters).toEqual([]);
  });

  it('survives malformed storage', () => {
    window.localStorage.setItem('basil.pensieve.userViewControls', '{not json');
    expect(loadUserViewControls()).toEqual(EMPTY_USER_CONTROLS);
  });

  it('drops values it does not recognize', () => {
    const cleaned = sanitizeUserViewControls({
      scope: { workStates: ['open', 'bogus', 7], minPriority: 99, minSeverity: 4, activeWithinDays: 5, waitingOnUserOnly: 'yes' },
      highlights: [
        { id: 'ok', condition: 'overdue', threshold: 'x', ring: 'pulse', color: 'nope', fade: true },
        { id: 'bad-condition', condition: 'whatever', ring: 'soft' },
        { condition: 'overdue', ring: 'soft' },
        'text',
        null,
      ],
    });
    expect(cleaned.scope).toEqual({
      workStates: ['open'],
      waitingOnUserOnly: false,
      decisionPendingOnly: false,
      minPriority: null,
      minSeverity: 4,
      activeWithinDays: null,
      keepFinishedOnOpenTasks: false,
      attributeFilters: [],
    });
    expect(cleaned.highlights).toEqual([
      { id: 'ok', condition: 'overdue', threshold: 3, ring: 'pulse', color: null, fade: true },
    ]);
  });

  it('treats a non-object as empty', () => {
    expect(sanitizeUserViewControls(null)).toBe(EMPTY_USER_CONTROLS);
    expect(sanitizeUserViewControls('text')).toBe(EMPTY_USER_CONTROLS);
  });
});
