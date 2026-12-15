import { useEffect, useMemo, useSyncExternalStore } from 'react';
import * as api from '../services/api';
import * as rulesApi from '../services/standingRulesApi';
import type {
  StandingRuleCounts,
  StandingRuleDraft,
  StandingRulePatch,
  StandingRulesSnapshot,
} from '../services/standingRulesApi';
import { wsManager } from '../services/websocket';

export type StandingRulesLoadState = 'idle' | 'loading' | 'ready' | 'error';

export interface StandingRulesEntry {
  snapshot: StandingRulesSnapshot | null;
  state: StandingRulesLoadState;
  error: string | null;
}

const EMPTY_COUNTS: StandingRuleCounts = Object.freeze({
  chain_active: 0,
  chain_paused: 0,
  chain_suggested: 0,
  global_active: 0,
  global_suggested: 0,
  suggested_total: 0,
});

const IDLE: StandingRulesEntry = Object.freeze({ snapshot: null, state: 'idle', error: null });
const MAX_UNWATCHED_ENTRIES = 12;

const entries = new Map<string, StandingRulesEntry>();
const interest = new Map<string, number>();
const requestSeq = new Map<string, number>();
const liveCounts = new Map<string, StandingRuleCounts>();
const unwatchedOrder: string[] = [];
const listeners = new Set<() => void>();
let detach: (() => void) | null = null;

function emit(): void {
  listeners.forEach((listener) => listener());
}

function sameCounts(left: StandingRuleCounts | undefined, right: StandingRuleCounts): boolean {
  return Boolean(left)
    && left!.chain_active === right.chain_active
    && left!.chain_paused === right.chain_paused
    && left!.chain_suggested === right.chain_suggested
    && left!.global_active === right.global_active
    && left!.global_suggested === right.global_suggested
    && left!.suggested_total === right.suggested_total;
}

function rememberCounts(rootId: string, counts: StandingRuleCounts | undefined): boolean {
  if (!counts) return false;
  if (sameCounts(liveCounts.get(rootId), counts)) return false;
  liveCounts.set(rootId, counts);
  return true;
}

function setEntry(rootId: string, entry: StandingRulesEntry): void {
  entries.set(rootId, entry);
  emit();
}

function canReachApi(): boolean {
  try {
    return typeof api.isApiReady === 'function' && api.isApiReady();
  } catch {
    return false;
  }
}

export async function refreshStandingRules(rootId: string): Promise<void> {
  if (!rootId || !canReachApi()) return;
  const seq = (requestSeq.get(rootId) ?? 0) + 1;
  requestSeq.set(rootId, seq);
  const previous = entries.get(rootId) ?? IDLE;
  if (previous.state !== 'ready') {
    setEntry(rootId, { snapshot: previous.snapshot, state: 'loading', error: null });
  }
  try {
    const snapshot = await rulesApi.getChainStandingRules(rootId);
    if (requestSeq.get(rootId) !== seq) return;
    rememberCounts(rootId, snapshot.counts);
    setEntry(rootId, { snapshot, state: 'ready', error: null });
  } catch (error) {
    if (requestSeq.get(rootId) !== seq) return;
    const message = error instanceof Error ? error.message : 'Standing rules could not be loaded.';
    setEntry(rootId, { snapshot: entries.get(rootId)?.snapshot ?? null, state: 'error', error: message });
  }
}

function handleEvent(event: { event_type: string; [key: string]: unknown }): void {
  if (event.event_type !== 'agent_rules_updated') return;
  const scope = typeof event.scope === 'string' ? event.scope : 'chain';
  const rootId = typeof event.root_task_id === 'string' ? event.root_task_id : '';
  const counts = event.counts as StandingRuleCounts | undefined;

  if (scope === 'global') {
    for (const key of interest.keys()) {
      void refreshStandingRules(key);
    }
    if (rootId && counts && rememberCounts(rootId, counts)) emit();
    return;
  }

  if (!rootId) return;
  if (counts && rememberCounts(rootId, counts)) emit();
  for (const key of interest.keys()) {
    if (key === rootId || entries.get(key)?.snapshot?.root_task_id === rootId) {
      void refreshStandingRules(key);
    }
  }
}

function attach(): void {
  const stopEvents = wsManager.subscribe(handleEvent);
  const stopConnect = wsManager.onConnect(() => {
    for (const key of interest.keys()) void refreshStandingRules(key);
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
  if (interest.get(rootId) === 1) void refreshStandingRules(rootId);
  return () => {
    const remaining = (interest.get(rootId) ?? 1) - 1;
    if (remaining > 0) {
      interest.set(rootId, remaining);
      return;
    }
    interest.delete(rootId);
    unwatchedOrder.push(rootId);
    while (unwatchedOrder.length > MAX_UNWATCHED_ENTRIES) {
      const oldest = unwatchedOrder.shift();
      if (oldest) {
        entries.delete(oldest);
        liveCounts.delete(oldest);
      }
    }
  };
}

export function useStandingRules(rootId: string) {
  useEffect(() => (rootId ? watch(rootId) : undefined), [rootId]);
  const entry = useSyncExternalStore(
    subscribe,
    () => (rootId ? entries.get(rootId) ?? IDLE : IDLE),
    () => IDLE,
  );

  const actions = useMemo(() => ({
    refresh: () => refreshStandingRules(rootId),
    addChainRule: async (draft: StandingRuleDraft) => {
      const result = await rulesApi.createChainStandingRule(rootId, draft);
      await refreshStandingRules(rootId);
      return result.rule;
    },
    updateChainRule: async (ruleId: string, patch: StandingRulePatch) => {
      const result = await rulesApi.updateChainStandingRule(rootId, ruleId, patch);
      await refreshStandingRules(rootId);
      return result.rule;
    },
    deleteChainRule: async (ruleId: string) => {
      await rulesApi.deleteChainStandingRule(rootId, ruleId);
      await refreshStandingRules(rootId);
    },
    undoChainRule: async (ruleId: string) => {
      const result = await rulesApi.undoChainStandingRule(rootId, ruleId);
      await refreshStandingRules(rootId);
      return result.rule;
    },
    acceptChainRule: async (ruleId: string, edits?: { title?: string; body?: string; expected_revision?: number }) => {
      const result = await rulesApi.acceptChainStandingRule(rootId, ruleId, edits);
      await refreshStandingRules(rootId);
      return result.rule;
    },
    dismissChainRule: async (ruleId: string) => {
      const result = await rulesApi.dismissChainStandingRule(rootId, ruleId);
      await refreshStandingRules(rootId);
      return result.rule;
    },
    promoteChainRule: async (ruleId: string, overrides?: { title?: string; body?: string }) => {
      const result = await rulesApi.promoteChainStandingRule(rootId, ruleId, overrides);
      await refreshStandingRules(rootId);
      return result.rule;
    },
    acceptGlobalRule: async (ruleId: string, edits?: { title?: string; body?: string; expected_revision?: number }) => {
      const result = await rulesApi.acceptGlobalStandingRule(ruleId, edits);
      await refreshStandingRules(rootId);
      return result.rule;
    },
    dismissGlobalRule: async (ruleId: string) => {
      const result = await rulesApi.dismissGlobalStandingRule(ruleId);
      await refreshStandingRules(rootId);
      return result.rule;
    },
  }), [rootId]);

  return { entry, actions };
}

export function useStandingRulesCounts(rootId: string): StandingRuleCounts {
  return useSyncExternalStore(
    subscribe,
    () => (rootId ? liveCounts.get(rootId) ?? entries.get(rootId)?.snapshot?.counts ?? EMPTY_COUNTS : EMPTY_COUNTS),
    () => EMPTY_COUNTS,
  );
}

/** Test helper to reset module-level caches between Vitest cases. */
export function resetStandingRulesStoreForTests(): void {
  entries.clear();
  interest.clear();
  requestSeq.clear();
  liveCounts.clear();
  unwatchedOrder.length = 0;
  emit();
}
