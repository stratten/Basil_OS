import { beforeEach, describe, expect, it } from 'vitest';
import type { GraphViewSpec } from '../pensieveApi';
import { hasSortableField, isHighlightConditionRelevant } from '../fieldRelevance';
import {
  EMPTY_STARTUP_PREFS,
  initialViewId,
  loadStartupPrefs,
  sanitizeStartupPrefs,
  saveStartupPrefs,
  savedViewIdFromStartup,
} from '../startupPrefs';
import { EMPTY_USER_SCOPE, applyUserScope, countActiveFilters, sanitizeUserViewControls } from '../viewFilters';
import { removeUserFilterChip, userFilterChips } from '../userFilterChips';
import { EMPTY_VIEW_EXTRAS, applyViewExtras, defaultDirectionFor, directionLabels } from '../viewExtras';

const BASE: GraphViewSpec = { title: 'Base', layout: 'grouped_cards', entity_types: ['checklist_item'], group_by_mode: 'entity_type' };
const FIELDS = [
  { key: 'activity', label: 'Recent activity', value_type: 'date', count: 4 },
  { key: 'priority', label: 'Priority', value_type: 'number', count: 2 },
];

describe('applyViewExtras', () => {
  it('returns the same spec object when no sort is chosen', () => {
    expect(applyViewExtras(BASE, EMPTY_VIEW_EXTRAS)).toBe(BASE);
  });

  it('lays the sort over the spec without touching the original', () => {
    const next = applyViewExtras(BASE, { ...EMPTY_VIEW_EXTRAS, sortBy: 'priority', sortDir: 'asc' });
    expect(next).toMatchObject({ sort_by: 'priority', sort_dir: 'asc' });
    expect(BASE.sort_by).toBeUndefined();
  });

  it('starts names A to Z and everything else high or new first, and words the direction by kind', () => {
    expect(defaultDirectionFor({ value_type: 'text' })).toBe('asc');
    expect(defaultDirectionFor({ value_type: 'date' })).toBe('desc');
    expect(defaultDirectionFor({ value_type: 'number' })).toBe('desc');
    expect(directionLabels('date')).toEqual({ desc: 'Newest first', asc: 'Oldest first' });
    expect(directionLabels('number')).toEqual({ desc: 'Highest first', asc: 'Lowest first' });
    expect(directionLabels('text')).toEqual({ asc: 'A to Z', desc: 'Z to A' });
  });
});

describe('field relevance', () => {
  it('offers every field while the fields are unknown', () => {
    expect(hasSortableField(undefined, 'priority')).toBe(true);
    expect(isHighlightConditionRelevant('severity_gte', undefined)).toBe(true);
  });

  it('offers a field only when something in view has a value for it', () => {
    expect(hasSortableField(FIELDS, 'priority')).toBe(true);
    expect(hasSortableField(FIELDS, 'severity')).toBe(false);
    expect(hasSortableField([], 'priority')).toBe(false);
  });

  it('keeps conditions that read no field and hides conditions whose field is absent', () => {
    expect(isHighlightConditionRelevant('waiting_on_user', [])).toBe(true);
    expect(isHighlightConditionRelevant('decision_pending', [])).toBe(true);
    expect(isHighlightConditionRelevant('priority_gte', FIELDS)).toBe(true);
    expect(isHighlightConditionRelevant('severity_gte', FIELDS)).toBe(false);
    expect(isHighlightConditionRelevant('overdue', FIELDS)).toBe(false);
  });
});

describe('keepFinishedOnOpenTasks', () => {
  it('is off in the empty scope, counts as a filter when on, and is laid over the spec', () => {
    expect(EMPTY_USER_SCOPE.keepFinishedOnOpenTasks).toBe(false);
    const scope = { ...EMPTY_USER_SCOPE, keepFinishedOnOpenTasks: true };
    expect(countActiveFilters(scope)).toBe(1);
    expect(applyUserScope(BASE, scope).keep_finished_on_open_tasks).toBe(true);
  });

  it('survives storage only when it is exactly true', () => {
    expect(sanitizeUserViewControls({ scope: { keepFinishedOnOpenTasks: true } }).scope.keepFinishedOnOpenTasks).toBe(true);
    expect(sanitizeUserViewControls({ scope: { keepFinishedOnOpenTasks: 'yes' } }).scope.keepFinishedOnOpenTasks).toBe(false);
  });

  it('has a chip that can be removed', () => {
    const controls = { scope: { ...EMPTY_USER_SCOPE, keepFinishedOnOpenTasks: true }, highlights: [] };
    expect(userFilterChips(controls)).toEqual([{ id: 'keepFinishedOnOpenTasks', label: 'Finished items kept on open tasks' }]);
    expect(removeUserFilterChip(controls, 'keepFinishedOnOpenTasks').scope.keepFinishedOnOpenTasks).toBe(false);
  });
});

describe('startup preferences', () => {
  beforeEach(() => window.localStorage.clear());

  it('is empty by default and opens the first built-in view', () => {
    expect(loadStartupPrefs()).toBe(EMPTY_STARTUP_PREFS);
    expect(initialViewId(EMPTY_STARTUP_PREFS)).toBe('open_work');
  });

  it('round-trips valid preferences and removes the entry when they are cleared', () => {
    saveStartupPrefs({ viewId: 'waiting_on_user', layout: 'constellation', hideFinished: true });
    expect(loadStartupPrefs()).toEqual({ viewId: 'waiting_on_user', layout: 'constellation', hideFinished: true });
    expect(initialViewId(loadStartupPrefs())).toBe('waiting_on_user');
    saveStartupPrefs(EMPTY_STARTUP_PREFS);
    expect(window.localStorage.getItem('basil.pensieve.startupPrefs')).toBeNull();
  });

  it('defers a saved view until the saved views have loaded', () => {
    const prefs = sanitizeStartupPrefs({ viewId: 'saved:abc123' });
    expect(prefs.viewId).toBe('saved:abc123');
    expect(initialViewId(prefs)).toBe('open_work');
    expect(savedViewIdFromStartup(prefs)).toBe('abc123');
    expect(savedViewIdFromStartup(EMPTY_STARTUP_PREFS)).toBeNull();
  });

  it('drops values it does not recognize and survives malformed storage', () => {
    expect(sanitizeStartupPrefs({ viewId: 'nope', layout: 'cube', hideFinished: 'yes' })).toBe(EMPTY_STARTUP_PREFS);
    expect(sanitizeStartupPrefs({ viewId: 'saved:' })).toBe(EMPTY_STARTUP_PREFS);
    expect(sanitizeStartupPrefs('text')).toBe(EMPTY_STARTUP_PREFS);
    window.localStorage.setItem('basil.pensieve.startupPrefs', '{not json');
    expect(loadStartupPrefs()).toBe(EMPTY_STARTUP_PREFS);
  });
});
