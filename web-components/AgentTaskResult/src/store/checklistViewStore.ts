import { useSyncExternalStore } from 'react';
import { resetDecisionDraftsForTests } from './decisionDraftStore';

/**
 * What the reader has opened of a chain's checklist: whether the full window is open and on which item, and where decisions are shown. It lives in the page, so it survives the surfaces unmounting and is gone when the app quits, except the choices of where decisions are shown and whether they are shown as a list or one at a time, which are remembered. The window never opens on its own.
 */
export type DecisionsPresentation = 'inline' | 'window';
/** Whether decisions are shown as one list, or one card at a time with the next one following each answer. */
export type DecisionsLayout = 'list' | 'single';

interface ChecklistView {
  windowRoot: string | null;
  // The item the window should show selected when it opens from a row.
  windowItemId: string | null;
  decisionsPresentation: DecisionsPresentation;
  decisionsLayout: DecisionsLayout;
  // Whether the decisions panel in the request is folded down to its header.
  decisionsCollapsed: boolean;
  // Whether the finished decisions (sent, done, dismissed) are shown under the ones still waiting. They are folded away until the reader asks, because on a long task they come to outnumber the open ones.
  decisionsHandledOpen: boolean;
  // The decision shown in one-at-a-time view. Held here so the arrows in a header and the card below them stay in step.
  decisionFocusId: string | null;
}

const PRESENTATION_KEY = 'basil.checklist.decisionsPresentation';
const LAYOUT_KEY = 'basil.checklist.decisionsLayout';

function readChoice<T extends string>(key: string, alternate: T, fallback: T): T {
  try {
    return window.localStorage.getItem(key) === alternate ? alternate : fallback;
  } catch {
    return fallback;
  }
}

/** Remembers a choice other than the default, and forgets the choice when it returns to the default. */
function writeChoice(key: string, value: string, fallback: string) {
  try {
    if (value === fallback) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // A page that cannot store the choice still honors it until it is closed.
  }
}

let view: ChecklistView = {
  windowRoot: null,
  windowItemId: null,
  decisionsPresentation: readChoice<DecisionsPresentation>(PRESENTATION_KEY, 'window', 'inline'),
  decisionsLayout: readChoice<DecisionsLayout>(LAYOUT_KEY, 'single', 'list'),
  decisionsCollapsed: false,
  decisionsHandledOpen: false,
  decisionFocusId: null,
};
const listeners = new Set<() => void>();

function publish(next: ChecklistView) {
  view = next;
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function openChecklistWindow(rootId: string, itemId?: string): void {
  const nextItem = itemId ?? null;
  if (view.windowRoot === rootId && view.windowItemId === nextItem) return;
  publish({ ...view, windowRoot: rootId, windowItemId: nextItem });
}

export function closeChecklistWindow(): void {
  if (view.windowRoot === null) return;
  publish({ ...view, windowRoot: null, windowItemId: null });
}

/** Chooses where decisions are shown: in the request itself, below the latest turn, or only in the checklist window. */
export function setDecisionsPresentation(value: DecisionsPresentation): void {
  if (view.decisionsPresentation === value) return;
  writeChoice(PRESENTATION_KEY, value, 'inline');
  publish({ ...view, decisionsPresentation: value });
}

/** Chooses between one list of every decision and one card at a time. */
export function setDecisionsLayout(value: DecisionsLayout): void {
  if (view.decisionsLayout === value) return;
  writeChoice(LAYOUT_KEY, value, 'list');
  publish({ ...view, decisionsLayout: value });
}

export function setDecisionsCollapsed(collapsed: boolean): void {
  if (view.decisionsCollapsed === collapsed) return;
  publish({ ...view, decisionsCollapsed: collapsed });
}

export function setDecisionsHandledOpen(open: boolean): void {
  if (view.decisionsHandledOpen === open) return;
  publish({ ...view, decisionsHandledOpen: open });
}

export function setDecisionFocus(itemId: string | null): void {
  if (view.decisionFocusId === itemId) return;
  publish({ ...view, decisionFocusId: itemId });
}

export function useChecklistWindowRoot(): string | null {
  return useSyncExternalStore(subscribe, () => view.windowRoot, () => null);
}

export function useChecklistWindowItemId(): string | null {
  return useSyncExternalStore(subscribe, () => view.windowItemId, () => null);
}

export function useDecisionsPresentation(): DecisionsPresentation {
  return useSyncExternalStore(subscribe, () => view.decisionsPresentation, () => 'inline');
}

export function useDecisionsLayout(): DecisionsLayout {
  return useSyncExternalStore(subscribe, () => view.decisionsLayout, () => 'list');
}

export function useDecisionsCollapsed(): boolean {
  return useSyncExternalStore(subscribe, () => view.decisionsCollapsed, () => false);
}

export function useDecisionsHandledOpen(): boolean {
  return useSyncExternalStore(subscribe, () => view.decisionsHandledOpen, () => false);
}

export function useDecisionFocus(): string | null {
  return useSyncExternalStore(subscribe, () => view.decisionFocusId, () => null);
}

/** Test seam: forget everything the reader opened or chose, including the remembered presentation and every draft answer. */
export function resetChecklistViewForTests(): void {
  writeChoice(PRESENTATION_KEY, 'inline', 'inline');
  writeChoice(LAYOUT_KEY, 'list', 'list');
  resetDecisionDraftsForTests();
  publish({ windowRoot: null, windowItemId: null, decisionsPresentation: 'inline', decisionsLayout: 'list', decisionsCollapsed: false, decisionsHandledOpen: false, decisionFocusId: null });
}
