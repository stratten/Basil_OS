import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { getTaskAutoApprove } from '../services/api';
import {
  answerTaskAutoApproveConfirmation as sendTaskAutoApproveConfirmationAnswer,
  registerTaskAutoApproveConfirmationHandler,
  registerTaskAutoApproveResultHandler,
  requestTaskAutoApprove,
} from '../services/bridge';

/** What a task chain's auto-approve switch looks like to the box showing it. The backend owns the real switch; this is the window's copy of it. */
export interface TaskAutoApproveState {
  enabled: boolean;
  /** A change is with native, which is asking the user to confirm it, or waiting on the backend. */
  pending: boolean;
  /** Set when native could not change the switch. A change the user declined is not an error and leaves nothing here. */
  error: string | null;
}

/** The question native is asking the user about turning a chain's switch on: what to say, and which request an answer belongs to. */
export interface TaskAutoApproveConfirmation {
  requestId: string;
  title: string;
  message: string;
}

const OFF: TaskAutoApproveState = { enabled: false, pending: false, error: null };

const stateByChain = new Map<string, TaskAutoApproveState>();
/** Chains whose real state has been read from the backend, so a box mounting again does not read it twice. */
const loadedChains = new Set<string>();
const loadingChains = new Set<string>();
/** Requests native has not answered yet, by request id, with the chain each belongs to. */
const pendingRequests = new Map<string, string>();
/** The question each chain's switch is waiting on the user to answer. Kept here, not in the box, so it survives the box being replaced while the question is open. */
const confirmationByChain = new Map<string, TaskAutoApproveConfirmation>();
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

export function getTaskAutoApproveState(chainKey: string): TaskAutoApproveState {
  return stateByChain.get(chainKey) ?? OFF;
}

export function getTaskAutoApproveConfirmation(chainKey: string): TaskAutoApproveConfirmation | null {
  return confirmationByChain.get(chainKey) ?? null;
}

function write(chainKey: string, next: TaskAutoApproveState) {
  const previous = getTaskAutoApproveState(chainKey);
  if (previous.enabled === next.enabled && previous.pending === next.pending && previous.error === next.error) return;
  stateByChain.set(chainKey, next);
  emit();
}

function ensureListening() {
  if (stopListening) return;
  const stopResults = registerTaskAutoApproveResultHandler((result) => {
    const chainKey = pendingRequests.get(result.requestId);
    if (chainKey === undefined) return;
    pendingRequests.delete(result.requestId);
    loadedChains.add(chainKey);
    // The request is over, so any question it still had open is moot.
    if (confirmationByChain.delete(chainKey)) emit();
    write(chainKey, {
      enabled: result.enabled,
      pending: false,
      error: result.status === 'failed' ? result.message || 'Auto-approve could not be changed.' : null,
    });
  });
  const stopConfirmations = registerTaskAutoApproveConfirmationHandler((request) => {
    const chainKey = pendingRequests.get(request.requestId);
    if (chainKey === undefined) {
      // A question for a request this window did not make, or already finished. Nobody can answer it, so native is told no and does not wait.
      sendTaskAutoApproveConfirmationAnswer({ requestId: request.requestId, allow: false });
      return;
    }
    confirmationByChain.set(chainKey, { requestId: request.requestId, title: request.title, message: request.message });
    emit();
  });
  stopListening = () => {
    stopResults();
    stopConfirmations();
  };
}

/** Reads the chain's real state once, so a switch turned on earlier shows as on when the box appears again. A failed read leaves the switch off and is tried again the next time a box mounts. */
export async function loadTaskAutoApprove(chainKey: string): Promise<void> {
  if (loadedChains.has(chainKey) || loadingChains.has(chainKey)) return;
  loadingChains.add(chainKey);
  try {
    const { enabled } = await getTaskAutoApprove(chainKey);
    loadedChains.add(chainKey);
    // A change the user made while this read was out is newer than the read.
    if (!getTaskAutoApproveState(chainKey).pending) write(chainKey, { ...getTaskAutoApproveState(chainKey), enabled });
  } catch {
    // The switch stays as it was; there is nothing for the reader to act on.
  } finally {
    loadingChains.delete(chainKey);
  }
}

/** Asks native to turn the switch on or off. Does nothing while an earlier change is still with native. */
export function setTaskAutoApprove(chainKey: string, enabled: boolean): void {
  const current = getTaskAutoApproveState(chainKey);
  if (current.pending || current.enabled === enabled) return;
  ensureListening();
  requestCounter += 1;
  const requestId = `task-auto-approve-${Date.now()}-${requestCounter}`;
  pendingRequests.set(requestId, chainKey);
  write(chainKey, { ...current, pending: true, error: null });
  requestTaskAutoApprove({ requestId, rootTaskId: chainKey, enabled });
}

/** Gives native the user's yes or no to the open question and closes it. The switch stays pending until native reports how the request ended. Does nothing when no question is open, so a second click on Allow cannot send a second answer. */
export function answerTaskAutoApproveConfirmation(chainKey: string, allow: boolean): void {
  const confirmation = confirmationByChain.get(chainKey);
  if (!confirmation) return;
  confirmationByChain.delete(chainKey);
  emit();
  sendTaskAutoApproveConfirmationAnswer({ requestId: confirmation.requestId, allow });
}

/** Test seam: forget every chain's switch and every request in flight. */
export function resetTaskAutoApproveStore(): void {
  confirmationByChain.clear();
  stateByChain.clear();
  loadedChains.clear();
  loadingChains.clear();
  pendingRequests.clear();
  stopListening?.();
  stopListening = null;
  requestCounter = 0;
  emit();
}

export interface UseTaskAutoApprove extends TaskAutoApproveState {
  setEnabled: (enabled: boolean) => void;
  /** The question waiting on the user, to draw beside the switch, or null. */
  confirmation: TaskAutoApproveConfirmation | null;
  /** Answers the open question: true to allow, false to cancel. */
  answerConfirmation: (allow: boolean) => void;
}

export function useTaskAutoApprove(chainKey: string): UseTaskAutoApprove {
  const state = useSyncExternalStore(
    subscribe,
    () => getTaskAutoApproveState(chainKey),
    () => OFF,
  );
  const confirmation = useSyncExternalStore(
    subscribe,
    () => getTaskAutoApproveConfirmation(chainKey),
    () => null,
  );
  useEffect(() => {
    ensureListening();
    void loadTaskAutoApprove(chainKey);
  }, [chainKey]);
  const setEnabled = useCallback((enabled: boolean) => setTaskAutoApprove(chainKey, enabled), [chainKey]);
  const answerConfirmation = useCallback((allow: boolean) => answerTaskAutoApproveConfirmation(chainKey, allow), [chainKey]);
  return { ...state, setEnabled, confirmation, answerConfirmation };
}
