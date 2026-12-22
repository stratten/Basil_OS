import { useSyncExternalStore } from 'react';

/**
 * What the user has typed or chosen for an item but not sent yet. Every surface that offers a reply (the inspector, the right-click menu, triage) reads and writes the same draft, so moving to another item or closing a panel never loses it. Drafts survive a reload.
 */
export interface ReplyDraft {
  text: string;
  /** The options ticked so far, or null while the user has not touched them (the proposal's suggestion applies). */
  selected: string[] | null;
  /** True once this answer was staged on the checklist item, and unchanged since. */
  staged: boolean;
  /** True when the user deliberately unselected the proposal's suggested option, so the suggestion must not come back. A draft that holds only this is remembered but is not something to send. */
  cleared?: boolean;
}

const STORAGE_KEY = 'basil.pensieve.replyDrafts';

let drafts: ReadonlyMap<string, ReplyDraft> = loadDrafts();
const listeners = new Set<() => void>();
let idsSnapshot: readonly string[] = [...drafts.entries()].filter(([, draft]) => !isEmptyDraft(draft) || draft.staged).map(([entityId]) => entityId);

function loadDrafts(): Map<string, ReplyDraft> {
  const loaded = new Map<string, ReplyDraft>();
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') {
      for (const [entityId, value] of Object.entries(parsed as Record<string, Partial<ReplyDraft>>)) {
        if (!value || typeof value.text !== 'string') continue;
        const selected = Array.isArray(value.selected) ? value.selected.filter((entry): entry is string => typeof entry === 'string') : null;
        loaded.set(entityId, { text: value.text, selected, staged: value.staged === true, ...(value.cleared === true ? { cleared: true } : {}) });
      }
    }
  } catch {
    // A missing or unreadable store just means there are no drafts yet.
  }
  return loaded;
}

function persistAndNotify(next: Map<string, ReplyDraft>): void {
  drafts = next;
  // A draft that only remembers an unselected suggestion has nothing to send, so it is not counted or sent.
  idsSnapshot = [...next.entries()].filter(([, draft]) => !isEmptyDraft(draft) || draft.staged).map(([entityId]) => entityId);
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(next)));
  } catch {
    // Storage can be full or blocked; the drafts still work for this session.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isEmptyDraft(draft: Pick<ReplyDraft, 'text' | 'selected'>): boolean {
  return draft.text.trim().length === 0 && (draft.selected === null || draft.selected.length === 0);
}

export function getReplyDraft(entityId: string): ReplyDraft | undefined {
  return drafts.get(entityId);
}

/** Saves the draft, or removes it when it holds nothing. */
export function setReplyDraft(entityId: string, draft: ReplyDraft): void {
  const next = new Map(drafts);
  if (isEmptyDraft(draft) && !draft.staged && !draft.cleared) next.delete(entityId);
  else next.set(entityId, draft);
  persistAndNotify(next);
}

export function clearReplyDraft(entityId: string): void {
  if (!drafts.has(entityId)) return;
  const next = new Map(drafts);
  next.delete(entityId);
  persistAndNotify(next);
}

export function useReplyDraft(entityId: string): ReplyDraft | undefined {
  return useSyncExternalStore(subscribe, () => drafts.get(entityId));
}

/** The ids of every item that has a draft, in the order the drafts were first made. */
export function useReplyDraftIds(): readonly string[] {
  return useSyncExternalStore(subscribe, () => idsSnapshot);
}

/** For tests: forget every draft in memory and in storage. */
export function resetReplyDrafts(): void {
  persistAndNotify(new Map());
}
