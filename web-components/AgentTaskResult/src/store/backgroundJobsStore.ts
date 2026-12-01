import { useEffect, useMemo, useSyncExternalStore } from 'react';
import * as api from '../services/api';
import * as backgroundJobsApi from '../services/backgroundJobsApi';
import type { BackgroundJob, BackgroundJobsSnapshot } from '../services/backgroundJobsApi';
import { wsManager } from '../services/websocket';

export interface BackgroundJobsEntry {
  jobs: readonly BackgroundJob[];
  /** True once the list has been read from the backend or from an event, so an empty list can be told from not yet loaded. */
  loaded: boolean;
}

const IDLE: BackgroundJobsEntry = Object.freeze({ jobs: Object.freeze([]) as readonly BackgroundJob[], loaded: false });
// Chains nobody is looking at stay cached so reopening one does not flash an empty tray, but only this many of them.
const MAX_UNWATCHED_ENTRIES = 12;

const entries = new Map<string, BackgroundJobsEntry>();
const interest = new Map<string, number>();
// A key the window watches may be any task of a chain; events name the chain's root, which a fetch tells us.
const rootOfKey = new Map<string, string>();
const requestSeq = new Map<string, number>();
const unwatchedOrder: string[] = [];
const listeners = new Set<() => void>();
let detach: (() => void) | null = null;

function emit() {
  listeners.forEach(listener => listener());
}

function setEntry(key: string, jobs: readonly BackgroundJob[]): void {
  entries.set(key, { jobs, loaded: true });
  emit();
}

function applySnapshot(key: string, snapshot: BackgroundJobsSnapshot): void {
  rootOfKey.set(key, snapshot.root_task_id);
  setEntry(key, snapshot.jobs);
}

/** Reload one chain's jobs. A later event or request wins, so a slow reply can never overwrite newer news. */
export async function refreshBackgroundJobs(key: string): Promise<void> {
  if (!key || !api.isApiReady()) return;
  const seq = (requestSeq.get(key) ?? 0) + 1;
  requestSeq.set(key, seq);
  try {
    const snapshot = await backgroundJobsApi.getBackgroundJobs(key);
    if (requestSeq.get(key) !== seq) return;
    applySnapshot(key, snapshot);
  } catch {
    // The tray is a convenience view of the chain's jobs, so a failed read leaves what is shown as it was; the next event or reconnect refreshes it.
  }
}

function isJobList(value: unknown): value is BackgroundJob[] {
  return Array.isArray(value);
}

function handleEvent(event: { event_type: string; [key: string]: unknown }): void {
  if (event.event_type !== 'background_jobs_updated') return;
  const rootId = typeof event.root_task_id === 'string' ? event.root_task_id : '';
  if (!rootId || !isJobList(event.jobs)) return;
  for (const key of interest.keys()) {
    if (key !== rootId && rootOfKey.get(key) !== rootId) continue;
    // The event is the newest word on this chain, so a fetch still in flight is out of date.
    requestSeq.set(key, (requestSeq.get(key) ?? 0) + 1);
    rootOfKey.set(key, rootId);
    setEntry(key, event.jobs);
  }
}

function attach() {
  const stopEvents = wsManager.subscribe(handleEvent);
  const stopConnect = wsManager.onConnect(() => {
    for (const key of interest.keys()) void refreshBackgroundJobs(key);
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

function watch(key: string): () => void {
  interest.set(key, (interest.get(key) ?? 0) + 1);
  const index = unwatchedOrder.indexOf(key);
  if (index >= 0) unwatchedOrder.splice(index, 1);
  if (interest.get(key) === 1) void refreshBackgroundJobs(key);
  return () => {
    const remaining = (interest.get(key) ?? 1) - 1;
    if (remaining > 0) {
      interest.set(key, remaining);
      return;
    }
    interest.delete(key);
    unwatchedOrder.push(key);
    while (unwatchedOrder.length > MAX_UNWATCHED_ENTRIES) {
      const evicted = unwatchedOrder.shift()!;
      entries.delete(evicted);
      rootOfKey.delete(evicted);
      requestSeq.delete(evicted);
    }
  };
}

export interface BackgroundJobsActions {
  stop: (jobId: string) => Promise<void>;
  dismiss: (jobId: string) => Promise<void>;
}

/** The answer to a Stop or Dismiss is the chain's new list, so the tray changes at once instead of waiting for the event. */
export function backgroundJobsActions(key: string): BackgroundJobsActions {
  const run = async (call: () => Promise<BackgroundJobsSnapshot>) => {
    requestSeq.set(key, (requestSeq.get(key) ?? 0) + 1);
    applySnapshot(key, await call());
  };
  return {
    stop: jobId => run(() => backgroundJobsApi.stopBackgroundJob(key, jobId)),
    dismiss: jobId => run(() => backgroundJobsApi.dismissBackgroundJob(key, jobId)),
  };
}

export interface BackgroundJobsView {
  entry: BackgroundJobsEntry;
  actions: BackgroundJobsActions;
}

/** One chain's background jobs, kept current by `background_jobs_updated` events. Pass `enabled: false` to stay idle. */
export function useBackgroundJobs(key: string | undefined, enabled = true): BackgroundJobsView {
  const entry = useSyncExternalStore(
    subscribe,
    () => (key ? entries.get(key) ?? IDLE : IDLE),
    () => IDLE,
  );
  useEffect(() => {
    if (!key || !enabled) return undefined;
    return watch(key);
  }, [key, enabled]);
  const actions = useMemo(() => backgroundJobsActions(key ?? ''), [key]);
  return useMemo(() => ({ entry, actions }), [entry, actions]);
}

/** Test helper: drop all cached state. */
export function resetBackgroundJobsStoreForTests() {
  entries.clear();
  interest.clear();
  rootOfKey.clear();
  requestSeq.clear();
  unwatchedOrder.length = 0;
  emit();
}
