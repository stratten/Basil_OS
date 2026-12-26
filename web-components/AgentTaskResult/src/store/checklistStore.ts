import { useEffect, useMemo, useSyncExternalStore } from 'react';
import * as api from '../services/api';
import * as checklistApi from '../services/checklistApi';
import type {
  ChecklistAnswer,
  ChecklistCounts,
  ChecklistItemChanges,
  ChecklistItemDraft,
  ChecklistSnapshot,
  DecisionMessage,
  DecisionSkip,
} from '../services/checklistApi';
import { wsManager } from '../services/websocket';

export type ChecklistLoadState = 'idle' | 'loading' | 'ready' | 'error';

export interface ChecklistEntry {
  snapshot: ChecklistSnapshot | null;
  state: ChecklistLoadState;
  error: string | null;
}

/** The counter every compact surface shows: items done over items tracked, plus whether anything waits on the user. */
export interface ChecklistLiveCounts {
  done: number;
  total: number;
  waitingUser: number;
  /** Proposals still waiting on the user's answer. */
  decisionsOpen: number;
  closed: boolean;
}

const IDLE: ChecklistEntry = Object.freeze({ snapshot: null, state: 'idle', error: null });
// Chains whose checklist nobody is looking at stay cached so reopening one does not flash a loading state, but only this many of them.
const MAX_UNWATCHED_ENTRIES = 12;

const entries = new Map<string, ChecklistEntry>();
const interest = new Map<string, number>();
const requestSeq = new Map<string, number>();
const liveCounts = new Map<string, ChecklistLiveCounts>();
const unwatchedOrder: string[] = [];
const listeners = new Set<() => void>();
let detach: (() => void) | null = null;

function emit() {
  listeners.forEach(listener => listener());
}

function sameCounts(left: ChecklistLiveCounts | undefined, right: ChecklistLiveCounts): boolean {
  return Boolean(left)
    && left!.done === right.done
    && left!.total === right.total
    && left!.waitingUser === right.waitingUser
    && left!.decisionsOpen === right.decisionsOpen
    && left!.closed === right.closed;
}

function rememberCounts(rootId: string, counts: ChecklistCounts | undefined, closedAt: string | null | undefined): void {
  if (!counts) return;
  const next: ChecklistLiveCounts = {
    done: counts.done,
    total: counts.total,
    waitingUser: counts.waiting_user,
    decisionsOpen: counts.decisions_open ?? 0,
    closed: Boolean(closedAt),
  };
  if (sameCounts(liveCounts.get(rootId), next)) return;
  liveCounts.set(rootId, next);
}

function setEntry(rootId: string, entry: ChecklistEntry): void {
  entries.set(rootId, entry);
  itemIndexCache = null;
  emit();
}

/** How many leading characters of an item's id the agent is shown; the same width the backend uses for the short id. */
export const CHECKLIST_SHORT_ID_CHARS = 8;

/** Every item id the agent is shown starts with this, the same prefix the backend adds in `agent_checklist_ids.py`. It lets text that names an item be recognized even after the item is gone. */
export const CHECKLIST_ITEM_ID_PREFIX = 'item-';

/** What an id the agent wrote resolves to: the item's title and status, and the chain that owns it. */
export interface ChecklistItemRef {
  rootId: string;
  itemId: string;
  title: string;
  status: string;
}

/** Short id to item. A short id that two cached items share is left out, so a reference is never resolved to the wrong item. */
export type ChecklistItemIndex = ReadonlyMap<string, ChecklistItemRef>;

const EMPTY_ITEM_INDEX: ChecklistItemIndex = new Map();
let itemIndexCache: ChecklistItemIndex | null = null;

function buildItemIndex(): ChecklistItemIndex {
  const found = new Map<string, ChecklistItemRef>();
  const ambiguous = new Set<string>();
  entries.forEach((entry, rootId) => {
    for (const item of entry.snapshot?.items ?? []) {
      const key = item.id.slice(0, CHECKLIST_SHORT_ID_CHARS).toLowerCase();
      if (key.length < CHECKLIST_SHORT_ID_CHARS || !item.title.trim()) continue;
      const existing = found.get(key);
      if (existing && existing.itemId !== item.id) {
        ambiguous.add(key);
        continue;
      }
      found.set(key, { rootId, itemId: item.id, title: item.title.trim(), status: item.status });
    }
  });
  ambiguous.forEach(key => found.delete(key));
  return found.size ? found : EMPTY_ITEM_INDEX;
}

/** The items of every checklist this page has loaded, by short id. The same object is returned until a checklist changes. */
export function getChecklistItemIndex(): ChecklistItemIndex {
  if (!itemIndexCache) itemIndexCache = buildItemIndex();
  return itemIndexCache;
}

/** Lets text that mentions an item by its short id show the title instead. Reads only what is already loaded and never fetches. */
export function useChecklistItemIndex(): ChecklistItemIndex {
  return useSyncExternalStore(subscribe, getChecklistItemIndex, () => EMPTY_ITEM_INDEX);
}

/** Reload one chain's checklist. The latest request wins, so a slow reply can never overwrite a newer one. */
export async function refreshChecklist(rootId: string): Promise<void> {
  if (!rootId || !api.isApiReady()) return;
  const seq = (requestSeq.get(rootId) ?? 0) + 1;
  requestSeq.set(rootId, seq);
  const previous = entries.get(rootId) ?? IDLE;
  if (previous.state !== 'ready') {
    setEntry(rootId, { snapshot: previous.snapshot, state: 'loading', error: null });
  }
  try {
    const snapshot = await checklistApi.getChecklist(rootId);
    if (requestSeq.get(rootId) !== seq) return;
    rememberCounts(rootId, snapshot.counts, snapshot.closed_at);
    setEntry(rootId, { snapshot, state: 'ready', error: null });
  } catch (error) {
    if (requestSeq.get(rootId) !== seq) return;
    const message = error instanceof Error ? error.message : 'The checklist could not be loaded.';
    setEntry(rootId, { snapshot: entries.get(rootId)?.snapshot ?? null, state: 'error', error: message });
  }
}

function handleEvent(event: { event_type: string; [key: string]: unknown }): void {
  if (event.event_type !== 'agent_checklist_updated') return;
  const rootId = typeof event.root_task_id === 'string' ? event.root_task_id : '';
  if (!rootId) return;
  const counts = event.counts as ChecklistCounts | undefined;
  const closedAt = typeof event.closed_at === 'string' ? event.closed_at : null;
  const before = liveCounts.get(rootId);
  rememberCounts(rootId, counts, closedAt);
  if (liveCounts.get(rootId) !== before) emit();
  for (const key of interest.keys()) {
    if (key === rootId || entries.get(key)?.snapshot?.root_task_id === rootId) void refreshChecklist(key);
  }
}

function attach() {
  const stopEvents = wsManager.subscribe(handleEvent);
  const stopConnect = wsManager.onConnect(() => {
    for (const key of interest.keys()) void refreshChecklist(key);
  });
  detach = () => {
    stopEvents();
    stopConnect();
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) attach();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && detach) {
      detach();
      detach = null;
    }
  };
}

function watch(rootId: string): () => void {
  interest.set(rootId, (interest.get(rootId) ?? 0) + 1);
  const index = unwatchedOrder.indexOf(rootId);
  if (index >= 0) unwatchedOrder.splice(index, 1);
  if (interest.get(rootId) === 1) void refreshChecklist(rootId);
  return () => {
    const remaining = (interest.get(rootId) ?? 1) - 1;
    if (remaining > 0) {
      interest.set(rootId, remaining);
      return;
    }
    interest.delete(rootId);
    unwatchedOrder.push(rootId);
    while (unwatchedOrder.length > MAX_UNWATCHED_ENTRIES) {
      const evicted = unwatchedOrder.shift()!;
      entries.delete(evicted);
      itemIndexCache = null;
      requestSeq.delete(evicted);
    }
  };
}

export interface ChecklistView {
  entry: ChecklistEntry;
  refresh: () => Promise<void>;
}

/** One chain's checklist, kept current by `agent_checklist_updated` events. Pass `enabled: false` to read the cache without fetching. */
export function useChecklist(rootId: string | undefined, enabled = true): ChecklistView {
  const entry = useSyncExternalStore(
    subscribe,
    () => (rootId ? entries.get(rootId) ?? IDLE : IDLE),
    () => IDLE,
  );
  useEffect(() => {
    if (!rootId || !enabled) return undefined;
    return watch(rootId);
  }, [rootId, enabled]);
  return useMemo(() => ({ entry, refresh: () => (rootId ? refreshChecklist(rootId) : Promise.resolve()) }), [entry, rootId]);
}

const NO_COUNTS: ChecklistLiveCounts | undefined = undefined;

/** The live counter for a chain, from the freshest event or fetch; `fallback` (a history row's counts) applies until one arrives. It never fetches. */
export function useChecklistCounts(rootId: string | undefined, fallback?: { done: number; total: number; waitingUser?: number }): ChecklistLiveCounts {
  const live = useSyncExternalStore(
    subscribe,
    () => (rootId ? liveCounts.get(rootId) : NO_COUNTS),
    () => NO_COUNTS,
  );
  const fallbackDone = fallback?.done ?? 0;
  const fallbackTotal = fallback?.total ?? 0;
  const fallbackWaitingUser = fallback?.waitingUser ?? 0;
  return useMemo(
    () => live ?? { done: fallbackDone, total: fallbackTotal, waitingUser: fallbackWaitingUser, decisionsOpen: 0, closed: false },
    [live, fallbackDone, fallbackTotal, fallbackWaitingUser],
  );
}

async function mutate<T>(rootId: string, run: () => Promise<T>): Promise<T> {
  try {
    const result = await run();
    await refreshChecklist(rootId);
    return result;
  } catch (error) {
    // A conflict means the shown version is stale; load the latest so the retry starts from it.
    if (checklistApi.isChecklistConflict(error)) await refreshChecklist(rootId);
    throw error;
  }
}

export interface ChecklistActions {
  addItem: (draft: ChecklistItemDraft) => Promise<unknown>;
  updateItem: (itemId: string, changes: ChecklistItemChanges) => Promise<unknown>;
  archiveItem: (itemId: string, archived: boolean) => Promise<unknown>;
  deleteItem: (itemId: string) => Promise<unknown>;
  closeList: (closed: boolean) => Promise<unknown>;
  saveNotes: (content: string, expectedRevision: number) => Promise<unknown>;
  offerAsTodo: (itemId: string) => Promise<{ todo_id: string; status: string }>;
  stageDecision: (itemId: string, proposalRevision: number, answer: ChecklistAnswer, expectedRevision?: number) => Promise<unknown>;
  unstageDecision: (itemId: string) => Promise<unknown>;
  submitDecisions: (itemIds: string[]) => Promise<{ messages: DecisionMessage[]; skipped: DecisionSkip[] }>;
  revertDecisions: (itemIds: string[]) => Promise<{ reverted: string[]; skipped: DecisionSkip[] }>;
}

export function checklistActions(rootId: string): ChecklistActions {
  return {
    addItem: draft => mutate(rootId, () => checklistApi.addChecklistItem(rootId, draft)),
    updateItem: (itemId, changes) => mutate(rootId, () => checklistApi.updateChecklistItem(rootId, itemId, changes)),
    archiveItem: (itemId, archived) => mutate(rootId, () => checklistApi.archiveChecklistItem(rootId, itemId, archived)),
    deleteItem: itemId => mutate(rootId, () => checklistApi.deleteChecklistItem(rootId, itemId)),
    closeList: closed => mutate(rootId, () => checklistApi.closeChecklist(rootId, closed)),
    saveNotes: (content, expectedRevision) => mutate(rootId, () => checklistApi.saveChecklistNotes(rootId, content, expectedRevision)),
    offerAsTodo: itemId => mutate(rootId, () => checklistApi.offerChecklistItemAsTodo(rootId, itemId)),
    stageDecision: (itemId, proposalRevision, answer, expectedRevision) => mutate(
      rootId,
      () => checklistApi.stageChecklistDecision(rootId, itemId, { proposal_revision: proposalRevision, answer, expected_revision: expectedRevision }),
    ),
    unstageDecision: itemId => mutate(rootId, () => checklistApi.unstageChecklistDecision(rootId, itemId)),
    submitDecisions: itemIds => mutate(rootId, () => checklistApi.submitChecklistDecisions(rootId, itemIds)),
    revertDecisions: itemIds => mutate(rootId, () => checklistApi.revertChecklistDecisions(rootId, itemIds)),
  };
}

/** Test helper: drop all cached state. */
export function resetChecklistStoreForTests() {
  entries.clear();
  itemIndexCache = null;
  interest.clear();
  requestSeq.clear();
  liveCounts.clear();
  unwatchedOrder.length = 0;
  emit();
}
