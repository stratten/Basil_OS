import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { getTaskIndependence } from '../services/api';
import { registerTaskIndependenceResultHandler, requestTaskIndependence } from '../services/bridge';

export type TaskIndependenceLevel = 'careful' | 'balanced' | 'independent';

/** What a task chain's independence level looks like to the control showing it. The backend owns the real level; this is the window's copy of it. */
export interface TaskIndependenceState {
  /** The backend has been read, so `level` is real. Until then the control is not usable. */
  loaded: boolean;
  level: TaskIndependenceLevel;
  /** The level Settings gives a chain with none of its own. */
  defaultLevel: TaskIndependenceLevel;
  /** A change is with native or the backend. */
  pending: boolean;
  /** Set when the level could not be changed. */
  error: string | null;
}

const FACTORY_DEFAULT: TaskIndependenceLevel = 'balanced';
const UNLOADED: TaskIndependenceState = { loaded: false, level: FACTORY_DEFAULT, defaultLevel: FACTORY_DEFAULT, pending: false, error: null };

const stateByChain = new Map<string, TaskIndependenceState>();
const loadingChains = new Set<string>();
/** Requests native has not answered yet, by request id, with the chain each belongs to and the level the chain had before it. */
const pendingRequests = new Map<string, { chainKey: string; previous: TaskIndependenceLevel }>();
const listeners = new Set<() => void>();
let requestCounter = 0;
let stopListening: (() => void) | null = null;

function emit() {
  for (const listener of Array.from(listeners)) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getTaskIndependenceState(chainKey: string): TaskIndependenceState {
  return stateByChain.get(chainKey) ?? UNLOADED;
}

function write(chainKey: string, next: TaskIndependenceState) {
  const previous = getTaskIndependenceState(chainKey);
  if (
    previous.loaded === next.loaded
    && previous.level === next.level
    && previous.defaultLevel === next.defaultLevel
    && previous.pending === next.pending
    && previous.error === next.error
  ) return;
  stateByChain.set(chainKey, next);
  emit();
}

function ensureListening() {
  if (stopListening) return;
  stopListening = registerTaskIndependenceResultHandler((result) => {
    const request = pendingRequests.get(result.requestId);
    if (request === undefined) return;
    pendingRequests.delete(result.requestId);
    const current = getTaskIndependenceState(request.chainKey);
    if (result.status === 'applied' && result.level) {
      write(request.chainKey, { ...current, loaded: true, level: result.level, defaultLevel: result.defaultLevel ?? current.defaultLevel, pending: false, error: null });
      return;
    }
    write(request.chainKey, { ...current, level: request.previous, pending: false, error: result.message || 'The independence setting could not be changed.' });
  });
}

/** Reads the chain's real level, so a level saved earlier shows when the control appears again. It is read again each time a control mounts, because Settings may have changed the default for a chain that has none of its own. A failed read leaves the control unusable and is tried again the next time one mounts. */
export async function loadTaskIndependence(chainKey: string): Promise<void> {
  if (loadingChains.has(chainKey)) return;
  loadingChains.add(chainKey);
  try {
    const { level, default_level: defaultLevel } = await getTaskIndependence(chainKey);
    const current = getTaskIndependenceState(chainKey);
    // A change the user made while this read was out is newer than the read.
    if (!current.pending) write(chainKey, { ...current, loaded: true, level, defaultLevel, error: null });
  } catch {
    // The control stays as it was; there is nothing for the reader to act on.
  } finally {
    loadingChains.delete(chainKey);
  }
}

/** Asks native to save the level. The control shows the new level at once and goes back to the old one if native reports a failure. Does nothing while an earlier change is still out or when the level is already the one asked for. */
export function setTaskIndependence(chainKey: string, level: TaskIndependenceLevel): void {
  const current = getTaskIndependenceState(chainKey);
  if (!current.loaded || current.pending || current.level === level) return;
  ensureListening();
  requestCounter += 1;
  const requestId = `task-independence-${Date.now()}-${requestCounter}`;
  pendingRequests.set(requestId, { chainKey, previous: current.level });
  write(chainKey, { ...current, level, pending: true, error: null });
  requestTaskIndependence({ requestId, rootTaskId: chainKey, level });
}

/** Test seam: forget every chain's level and every request in flight. */
export function resetTaskIndependenceStore(): void {
  stateByChain.clear();
  loadingChains.clear();
  pendingRequests.clear();
  stopListening?.();
  stopListening = null;
  requestCounter = 0;
  emit();
}

export interface UseTaskIndependence extends TaskIndependenceState {
  setLevel: (level: TaskIndependenceLevel) => void;
}

export function useTaskIndependence(chainKey: string): UseTaskIndependence {
  const state = useSyncExternalStore(
    subscribe,
    () => getTaskIndependenceState(chainKey),
    () => UNLOADED,
  );
  useEffect(() => {
    ensureListening();
    void loadTaskIndependence(chainKey);
  }, [chainKey]);
  const setLevel = useCallback((level: TaskIndependenceLevel) => setTaskIndependence(chainKey, level), [chainKey]);
  return { ...state, setLevel };
}
