import { useEffect, useSyncExternalStore } from 'react';
import * as api from '../services/api';
import * as graphApi from '../services/entityGraphApi';
import type { TaskGraphContext } from '../services/entityGraphApi';
import { wsManager } from '../services/websocket';

export interface EntityGraphEntry {
  context: TaskGraphContext | null;
  state: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
}

const IDLE: EntityGraphEntry = Object.freeze({ context: null, state: 'idle', error: null });
const entries = new Map<string, EntityGraphEntry>();
const listeners = new Map<string, Set<() => void>>();
const inflight = new Map<string, Promise<void>>();
let detachWs: (() => void) | null = null;

function emit(rootTaskId: string): void {
  listeners.get(rootTaskId)?.forEach((fn) => fn());
}

function setEntry(rootTaskId: string, next: EntityGraphEntry): void {
  entries.set(rootTaskId, next);
  emit(rootTaskId);
}

function canReachApi(): boolean {
  try {
    return typeof api.isApiReady === 'function' ? api.isApiReady() : true;
  } catch {
    return false;
  }
}

function bindWebSocketOnce(): void {
  if (detachWs) return;
  const stopEvents = typeof wsManager?.subscribe === 'function'
    ? wsManager.subscribe((event: unknown) => {
        if (!event || typeof event !== 'object') return;
        const payload = event as Record<string, unknown>;
        if (payload.event_type !== 'entity_graph_updated') return;
        const targetRoot = typeof payload.root_task_id === 'string' ? payload.root_task_id : null;
        if (targetRoot && listeners.has(targetRoot)) {
          void refreshTaskGraphContext(targetRoot);
          return;
        }
        for (const watchedRoot of listeners.keys()) {
          void refreshTaskGraphContext(watchedRoot);
        }
      })
    : () => {};
  const stopConnect = typeof wsManager?.onConnect === 'function'
    ? wsManager.onConnect(() => {
        for (const watchedRoot of listeners.keys()) {
          void refreshTaskGraphContext(watchedRoot);
        }
      })
    : () => {};
  detachWs = () => {
    stopEvents();
    stopConnect();
  };
}

export async function refreshTaskGraphContext(rootTaskId: string): Promise<void> {
  if (!rootTaskId || !canReachApi()) return;
  if (inflight.has(rootTaskId)) return inflight.get(rootTaskId);
  const current = entries.get(rootTaskId) ?? IDLE;
  if (!current.context) {
    setEntry(rootTaskId, { ...current, state: 'loading', error: null });
  }
  const job = Promise.resolve()
    .then(() => graphApi.fetchTaskGraphContext(rootTaskId))
    .then((context) => {
      setEntry(rootTaskId, { context, state: 'ready', error: null });
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : 'Unable to load linked work.';
      setEntry(rootTaskId, { context: current.context, state: 'error', error: message });
    })
    .finally(() => {
      inflight.delete(rootTaskId);
    });
  inflight.set(rootTaskId, job);
  return job;
}

export async function reviewEdgeAndRefresh(
  rootTaskId: string,
  edgeId: string,
  action: 'undo' | 'accept' | 'dismiss',
): Promise<void> {
  await graphApi.reviewGraphEdge(edgeId, action);
  await refreshTaskGraphContext(rootTaskId);
}

export async function reviewAttributeAndRefresh(
  rootTaskId: string,
  attributeId: string,
  action: 'undo' | 'accept' | 'dismiss',
): Promise<void> {
  await graphApi.reviewGraphAttribute(attributeId, action);
  await refreshTaskGraphContext(rootTaskId);
}

export function useTaskGraphContext(rootTaskId: string): EntityGraphEntry {
  useEffect(() => {
    if (!rootTaskId) return;
    bindWebSocketOnce();
    void refreshTaskGraphContext(rootTaskId);
  }, [rootTaskId]);

  return useSyncExternalStore(
    (onStoreChange) => {
      if (!rootTaskId) return () => {};
      let set = listeners.get(rootTaskId);
      if (!set) {
        set = new Set();
        listeners.set(rootTaskId, set);
      }
      set.add(onStoreChange);
      return () => {
        set?.delete(onStoreChange);
        if (set && set.size === 0) listeners.delete(rootTaskId);
      };
    },
    () => entries.get(rootTaskId) ?? IDLE,
    () => IDLE,
  );
}
