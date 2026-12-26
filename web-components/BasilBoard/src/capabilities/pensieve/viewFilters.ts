import {
  countActiveSelections,
  sanitizeSelections,
  toAttributeFilterRequests,
  type AttributeFilterSelection,
} from '@shared/graph/attributeFilters';
import type {
  GraphRenderColor,
  GraphRenderGlow,
  GraphRenderPredicate,
  GraphRenderRule,
  GraphViewSpec,
} from './pensieveApi';

/** Filters the user sets directly in the Filters dialog. They narrow whatever view is active and never edit the view itself. */
export interface UserScope {
  /** Empty means no restriction on work state. */
  workStates: string[];
  waitingOnUserOnly: boolean;
  decisionPendingOnly: boolean;
  minPriority: number | null;
  minSeverity: number | null;
  activeWithinDays: number | null;
  /** With Hide finished on, keeps a finished item when the task that owns it is still open. */
  keepFinishedOnOpenTasks: boolean;
  /** What the user picked in the Fields section: values of a field to keep, and "No value". Items must match every field that has a choice. */
  attributeFilters: AttributeFilterSelection[];
}

export const EMPTY_USER_SCOPE: UserScope = {
  workStates: [],
  waitingOnUserOnly: false,
  decisionPendingOnly: false,
  minPriority: null,
  minSeverity: null,
  activeWithinDays: null,
  keepFinishedOnOpenTasks: false,
  attributeFilters: [],
};

export const WORK_STATE_CHOICES: readonly string[] = [
  'open',
  'in_progress',
  'waiting_user',
  'waiting_external',
  'done',
  'canceled',
  'archived',
];

export const THRESHOLD_CHOICES: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export const ACTIVE_WITHIN_CHOICES: ReadonlyArray<{ days: number; label: string }> = [
  { days: 1, label: 'Last day' },
  { days: 3, label: 'Last 3 days' },
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
];

export function countActiveFilters(scope: UserScope): number {
  return (
    (scope.workStates.length > 0 ? 1 : 0)
    + (scope.waitingOnUserOnly ? 1 : 0)
    + (scope.decisionPendingOnly ? 1 : 0)
    + (scope.minPriority !== null ? 1 : 0)
    + (scope.minSeverity !== null ? 1 : 0)
    + (scope.activeWithinDays !== null ? 1 : 0)
    + (scope.keepFinishedOnOpenTasks ? 1 : 0)
    + countActiveSelections(scope.attributeFilters)
  );
}

/** The spec with the user's filters laid over it. An empty scope returns the same object so memoized consumers do not reload. */
export function applyUserScope(spec: GraphViewSpec, scope: UserScope): GraphViewSpec {
  if (countActiveFilters(scope) === 0) return spec;
  const next: GraphViewSpec = { ...spec };
  if (scope.workStates.length > 0) next.work_states = [...scope.workStates];
  if (scope.waitingOnUserOnly) next.waiting_on_user_only = true;
  if (scope.decisionPendingOnly) next.decision_pending_only = true;
  if (scope.minPriority !== null) next.min_priority = scope.minPriority;
  if (scope.minSeverity !== null) next.min_severity = scope.minSeverity;
  if (scope.activeWithinDays !== null) next.active_within_days = scope.activeWithinDays;
  if (scope.keepFinishedOnOpenTasks) next.keep_finished_on_open_tasks = true;
  const attributeFilters = toAttributeFilterRequests(scope.attributeFilters);
  if (attributeFilters.length > 0) next.attribute_filters = [...(spec.attribute_filters ?? []), ...attributeFilters];
  return next;
}

export type HighlightCondition =
  | 'priority_gte'
  | 'severity_gte'
  | 'waiting_on_user'
  | 'decision_pending'
  | 'overdue';

export interface HighlightConditionChoice {
  value: HighlightCondition;
  label: string;
  needsThreshold: boolean;
}

export const HIGHLIGHT_CONDITIONS: readonly HighlightConditionChoice[] = [
  { value: 'priority_gte', label: 'Priority at or above', needsThreshold: true },
  { value: 'severity_gte', label: 'Severity at or above', needsThreshold: true },
  { value: 'waiting_on_user', label: 'Waiting on you', needsThreshold: false },
  { value: 'decision_pending', label: 'Has an open decision', needsThreshold: false },
  { value: 'overdue', label: 'Overdue', needsThreshold: false },
];

/** One rule the user built in the Highlight tab. It becomes a view render rule when the view loads. */
export interface HighlightRuleDraft {
  id: string;
  condition: HighlightCondition;
  /** Used only by the two threshold conditions. */
  threshold: number;
  ring: GraphRenderGlow;
  color: GraphRenderColor | null;
  fade: boolean;
}

export const FADED_OPACITY = 0.45;
export const USER_RULE_ID_PREFIX = 'user:';
/** User rules sort after every rule the assistant or a saved view is likely to set, so the user's choice wins a conflict. */
const USER_RULE_PRIORITY_BASE = 1000;

let draftCounter = 0;

export function newHighlightDraft(): HighlightRuleDraft {
  draftCounter += 1;
  return {
    id: `h${Date.now().toString(36)}${draftCounter}`,
    condition: 'priority_gte',
    threshold: 3,
    ring: 'soft',
    color: null,
    fade: false,
  };
}

export function describeHighlight(draft: HighlightRuleDraft): string {
  switch (draft.condition) {
    case 'priority_gte':
      return `Priority ${draft.threshold} or above`;
    case 'severity_gte':
      return `Severity ${draft.threshold} or above`;
    case 'waiting_on_user':
      return 'Waiting on you';
    case 'decision_pending':
      return 'Has an open decision';
    case 'overdue':
      return 'Overdue';
  }
}

function predicateFor(draft: HighlightRuleDraft): GraphRenderPredicate {
  switch (draft.condition) {
    case 'priority_gte':
      return { priority_gte: draft.threshold };
    case 'severity_gte':
      return { severity_gte: draft.threshold };
    case 'waiting_on_user':
      return { waiting_on_user: true };
    case 'decision_pending':
      return { decision_pending: true };
    case 'overdue':
      return { overdue: true };
  }
}

/** A rule that styles nothing is dropped. The ring is left out when it is "none" because the evaluator treats any glow value as an override and would erase a ring another rule set. */
export function renderRuleFromDraft(draft: HighlightRuleDraft, index: number): GraphRenderRule | null {
  if (draft.ring === 'none' && draft.color === null && !draft.fade) return null;
  return {
    id: `${USER_RULE_ID_PREFIX}${draft.id}`,
    label: describeHighlight(draft),
    priority: USER_RULE_PRIORITY_BASE + index,
    when: predicateFor(draft),
    style: {
      ...(draft.ring !== 'none' ? { glow: draft.ring } : {}),
      ...(draft.color ? { color: draft.color } : {}),
      ...(draft.fade ? { opacity: FADED_OPACITY } : {}),
    },
  };
}

/** The spec with the user's highlight rules appended to whatever render rules it already has. No rules returns the same object. */
export function applyUserHighlights(spec: GraphViewSpec, drafts: readonly HighlightRuleDraft[]): GraphViewSpec {
  const rules: GraphRenderRule[] = [];
  drafts.forEach((draft, index) => {
    const rule = renderRuleFromDraft(draft, index);
    if (rule) rules.push(rule);
  });
  if (rules.length === 0) return spec;
  return { ...spec, render_rules: [...(spec.render_rules ?? []), ...rules] };
}

export interface UserViewControls {
  scope: UserScope;
  highlights: HighlightRuleDraft[];
}

export const EMPTY_USER_CONTROLS: UserViewControls = { scope: EMPTY_USER_SCOPE, highlights: [] };

const STORAGE_KEY = 'basil.pensieve.userViewControls';
const CONDITION_VALUES: readonly string[] = HIGHLIGHT_CONDITIONS.map((choice) => choice.value);
const GLOW_VALUES: readonly string[] = ['none', 'soft', 'pulse'];
const COLOR_VALUES: readonly string[] = ['danger', 'warning', 'success', 'primary', 'secondary', 'muted'];

function numberOrNull(value: unknown, allowed: readonly number[]): number | null {
  return typeof value === 'number' && allowed.includes(value) ? value : null;
}

/** Turns anything read from storage into a valid value, dropping what it does not recognize, so a stale or hand-edited entry cannot break the view. */
export function sanitizeUserViewControls(raw: unknown): UserViewControls {
  if (typeof raw !== 'object' || raw === null) return EMPTY_USER_CONTROLS;
  const input = raw as { scope?: Record<string, unknown>; highlights?: unknown };
  const scopeInput = input.scope && typeof input.scope === 'object' ? input.scope : {};
  const workStates = Array.isArray(scopeInput.workStates)
    ? scopeInput.workStates.filter((state): state is string => typeof state === 'string' && WORK_STATE_CHOICES.includes(state))
    : [];
  const scope: UserScope = {
    workStates,
    waitingOnUserOnly: scopeInput.waitingOnUserOnly === true,
    decisionPendingOnly: scopeInput.decisionPendingOnly === true,
    minPriority: numberOrNull(scopeInput.minPriority, THRESHOLD_CHOICES),
    minSeverity: numberOrNull(scopeInput.minSeverity, THRESHOLD_CHOICES),
    activeWithinDays: numberOrNull(scopeInput.activeWithinDays, ACTIVE_WITHIN_CHOICES.map((choice) => choice.days)),
    keepFinishedOnOpenTasks: scopeInput.keepFinishedOnOpenTasks === true,
    attributeFilters: sanitizeSelections(scopeInput.attributeFilters),
  };
  const highlights: HighlightRuleDraft[] = [];
  if (Array.isArray(input.highlights)) {
    for (const item of input.highlights) {
      if (typeof item !== 'object' || item === null) continue;
      const rule = item as Record<string, unknown>;
      if (typeof rule.id !== 'string' || rule.id === '') continue;
      if (typeof rule.condition !== 'string' || !CONDITION_VALUES.includes(rule.condition)) continue;
      if (typeof rule.ring !== 'string' || !GLOW_VALUES.includes(rule.ring)) continue;
      highlights.push({
        id: rule.id,
        condition: rule.condition as HighlightCondition,
        threshold: numberOrNull(rule.threshold, THRESHOLD_CHOICES) ?? 3,
        ring: rule.ring as GraphRenderGlow,
        color: typeof rule.color === 'string' && COLOR_VALUES.includes(rule.color) ? (rule.color as GraphRenderColor) : null,
        fade: rule.fade === true,
      });
    }
  }
  return { scope, highlights };
}

export function loadUserViewControls(): UserViewControls {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (!stored) return EMPTY_USER_CONTROLS;
    return sanitizeUserViewControls(JSON.parse(stored));
  } catch {
    return EMPTY_USER_CONTROLS;
  }
}

export function saveUserViewControls(controls: UserViewControls): void {
  try {
    if (countActiveFilters(controls.scope) === 0 && controls.highlights.length === 0) {
      window.localStorage.removeItem(STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(controls));
  } catch {
    // Storage can be unavailable or full. The controls still work for this session.
  }
}
