import { describeSelection, removeSelection } from '@shared/graph/attributeFilters';
import { formatWorkState } from './pensieveFormat';
import {
  EMPTY_USER_SCOPE,
  describeHighlight,
  type HighlightRuleDraft,
  type UserViewControls,
} from './viewFilters';

export interface UserFilterChip {
  /** A scope field name such as `minPriority`, or `highlight:` followed by the highlight's id. */
  id: string;
  label: string;
}

export const HIGHLIGHT_CHIP_PREFIX = 'highlight:';
export const ATTRIBUTE_CHIP_PREFIX = 'attr:';

const COLOR_NAMES: Record<string, string> = {
  danger: 'red',
  warning: 'amber',
  success: 'green',
  primary: 'blue',
  secondary: 'secondary color',
  muted: 'muted',
};

const RING_NAMES: Record<string, string> = {
  soft: 'steady ring',
  pulse: 'pulsing ring',
};

/** What a highlight does to the items it matches, in words. */
export function describeHighlightStyle(draft: HighlightRuleDraft): string {
  const parts: string[] = [];
  if (RING_NAMES[draft.ring]) parts.push(RING_NAMES[draft.ring]);
  if (draft.color) parts.push(COLOR_NAMES[draft.color] ?? draft.color);
  if (draft.fade) parts.push('faded');
  return parts.length > 0 ? parts.join(', ') : 'no style yet';
}

function activeWithinLabel(days: number): string {
  return days === 1 ? 'Active in the last day' : `Active in the last ${days} days`;
}

/** One chip for each filter that is on and each highlight, in a fixed order: filters first, then highlights. */
export function userFilterChips(controls: UserViewControls): UserFilterChip[] {
  const { scope, highlights } = controls;
  const chips: UserFilterChip[] = [];
  if (scope.workStates.length > 0) {
    chips.push({ id: 'workStates', label: `States: ${scope.workStates.map(formatWorkState).join(', ')}` });
  }
  if (scope.waitingOnUserOnly) chips.push({ id: 'waitingOnUserOnly', label: 'Only items waiting on you' });
  if (scope.decisionPendingOnly) chips.push({ id: 'decisionPendingOnly', label: 'Only items with an open decision' });
  if (scope.minPriority !== null) chips.push({ id: 'minPriority', label: `Priority ${scope.minPriority} or above` });
  if (scope.minSeverity !== null) chips.push({ id: 'minSeverity', label: `Severity ${scope.minSeverity} or above` });
  if (scope.activeWithinDays !== null) chips.push({ id: 'activeWithinDays', label: activeWithinLabel(scope.activeWithinDays) });
  if (scope.keepFinishedOnOpenTasks) chips.push({ id: 'keepFinishedOnOpenTasks', label: 'Finished items kept on open tasks' });
  for (const selection of scope.attributeFilters) {
    chips.push({ id: `${ATTRIBUTE_CHIP_PREFIX}${selection.key}`, label: describeSelection(selection) });
  }
  for (const draft of highlights) {
    chips.push({
      id: `${HIGHLIGHT_CHIP_PREFIX}${draft.id}`,
      label: `Highlight: ${describeHighlight(draft)}, ${describeHighlightStyle(draft)}`,
    });
  }
  return chips;
}

/** The controls with the one filter or highlight behind `chipId` removed. An id that matches nothing returns the same object. */
export function removeUserFilterChip(controls: UserViewControls, chipId: string): UserViewControls {
  if (chipId.startsWith(HIGHLIGHT_CHIP_PREFIX)) {
    const highlightId = chipId.slice(HIGHLIGHT_CHIP_PREFIX.length);
    if (!controls.highlights.some((draft) => draft.id === highlightId)) return controls;
    return { ...controls, highlights: controls.highlights.filter((draft) => draft.id !== highlightId) };
  }
  if (chipId.startsWith(ATTRIBUTE_CHIP_PREFIX)) {
    const key = chipId.slice(ATTRIBUTE_CHIP_PREFIX.length);
    if (!controls.scope.attributeFilters.some((selection) => selection.key === key)) return controls;
    return { ...controls, scope: { ...controls.scope, attributeFilters: removeSelection(controls.scope.attributeFilters, key) } };
  }
  const scope = { ...controls.scope };
  switch (chipId) {
    case 'workStates':
      scope.workStates = EMPTY_USER_SCOPE.workStates;
      break;
    case 'waitingOnUserOnly':
      scope.waitingOnUserOnly = EMPTY_USER_SCOPE.waitingOnUserOnly;
      break;
    case 'decisionPendingOnly':
      scope.decisionPendingOnly = EMPTY_USER_SCOPE.decisionPendingOnly;
      break;
    case 'minPriority':
      scope.minPriority = EMPTY_USER_SCOPE.minPriority;
      break;
    case 'minSeverity':
      scope.minSeverity = EMPTY_USER_SCOPE.minSeverity;
      break;
    case 'activeWithinDays':
      scope.activeWithinDays = EMPTY_USER_SCOPE.activeWithinDays;
      break;
    case 'keepFinishedOnOpenTasks':
      scope.keepFinishedOnOpenTasks = EMPTY_USER_SCOPE.keepFinishedOnOpenTasks;
      break;
    default:
      return controls;
  }
  return { ...controls, scope };
}
