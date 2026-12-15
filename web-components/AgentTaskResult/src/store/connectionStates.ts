import { useSyncExternalStore } from 'react';
import * as api from '../services/api';
import { wsManager } from '../services/websocket';

export type ConnectionStateKind = 'waiting_for_model' | 'reconnecting';
export type ConnectionAction = 'retry_now' | 'pause_now' | 'switch_fallback_now' | 'dont_switch_pause';

/** Live model-silence or reconnection status for one running Agent Task. */
export interface ConnectionState {
  state: ConnectionStateKind;
  modelLabel: string;
  startedAtMs: number;
  attempt: number;
  nextRetryAtMs: number | null;
  deadlineAtMs: number | null;
  fallbackModelLabel: string | null;
  reason: string;
}

export type ConnectionStatesByTask = Readonly<Record<string, ConnectionState>>;

const EMPTY: ConnectionStatesByTask = Object.freeze({});

let snapshot: ConnectionStatesByTask = EMPTY;
let requestSeq = 0;
let updatedDuringReload: Record<string, ConnectionState> = {};
let clearedDuringReload = new Set<string>();
let detach: (() => void) | null = null;
const listeners = new Set<() => void>();

function publish(next: ConnectionStatesByTask) {
  snapshot = next;
  listeners.forEach(listener => listener());
}

function parseState(raw: Record<string, unknown>): ConnectionState | null {
  const kind = raw.state;
  if (kind !== 'waiting_for_model' && kind !== 'reconnecting') return null;
  const startedAtMs = Number(raw.started_at_epoch_ms);
  if (!Number.isFinite(startedAtMs)) return null;
  const nextRetry = raw.next_retry_at_epoch_ms == null ? null : Number(raw.next_retry_at_epoch_ms);
  const deadline = raw.deadline_at_epoch_ms == null ? null : Number(raw.deadline_at_epoch_ms);
  const fallback = typeof raw.fallback_model_label === 'string' && raw.fallback_model_label.trim()
    ? raw.fallback_model_label.trim()
    : null;
  return {
    state: kind,
    modelLabel: typeof raw.model_label === 'string' ? raw.model_label : '',
    startedAtMs,
    attempt: Number.isFinite(Number(raw.attempt)) ? Number(raw.attempt) : 0,
    nextRetryAtMs: nextRetry !== null && Number.isFinite(nextRetry) ? nextRetry : null,
    deadlineAtMs: deadline !== null && Number.isFinite(deadline) ? deadline : null,
    fallbackModelLabel: fallback,
    reason: typeof raw.reason === 'string' ? raw.reason : '',
  };
}

/** Ask the backend which tasks are waiting on a silent model or reconnecting, so freshly opened windows show accurate countdowns. */
export async function refreshConnectionStates(): Promise<void> {
  try {
    if (typeof api.isApiReady !== 'function' || !api.isApiReady()) return;
  } catch {
    return;
  }
  const seq = ++requestSeq;
  updatedDuringReload = {};
  clearedDuringReload = new Set();
  try {
    const response = await api.getActiveConnectionStates();
    if (seq !== requestSeq) return;
    const next: Record<string, ConnectionState> = {};
    for (const item of response.states ?? []) {
      const parsed = parseState(item as unknown as Record<string, unknown>);
      if (item.agent_task_id && parsed) {
        next[item.agent_task_id] = parsed;
      }
    }
    Object.assign(next, updatedDuringReload);
    clearedDuringReload.forEach(taskId => { delete next[taskId]; });
    publish(next);
  } catch (error) {
    if (seq === requestSeq) console.warn('[ConnectionStates] Failed to load active connection states:', error);
  }
}

function applyEvent(event: { event_type: string; [key: string]: unknown }) {
  const taskId = typeof event.connection_task_id === 'string' ? event.connection_task_id : '';
  if (!taskId) return;
  if (event.event_type === 'agent_connection_state_updated') {
    const parsed = parseState(event);
    if (!parsed) return;
    updatedDuringReload[taskId] = parsed;
    clearedDuringReload.delete(taskId);
    publish({ ...snapshot, [taskId]: parsed });
  } else if (event.event_type === 'agent_connection_state_cleared' || event.event_type === 'agent_task_canceled') {
    delete updatedDuringReload[taskId];
    clearedDuringReload.add(taskId);
    if (!(taskId in snapshot)) return;
    const next = { ...snapshot };
    delete next[taskId];
    publish(next);
  }
}

function attach() {
  const stopEvents = wsManager.subscribe(event => {
    if (
      event.event_type === 'agent_connection_state_updated'
      || event.event_type === 'agent_connection_state_cleared'
    ) {
      applyEvent(event);
    } else if (event.event_type === 'agent_task_canceled' && typeof event.agent_task_id === 'string') {
      applyEvent({ ...event, connection_task_id: event.agent_task_id });
    }
  });
  const stopConnect = wsManager.onConnect(() => {
    if (snapshot !== EMPTY) publish(EMPTY);
    void refreshConnectionStates();
  });
  detach = () => {
    stopEvents();
    stopConnect();
  };
  void refreshConnectionStates();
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

/** Live model-silence or reconnection state for one Agent Task, or undefined when healthy. */
export function useConnectionState(agentTaskId: string | undefined): ConnectionState | undefined {
  const states = useSyncExternalStore(subscribe, () => snapshot, () => EMPTY);
  return agentTaskId ? states[agentTaskId] : undefined;
}

/** Test helper: drop all cached state. */
export function resetConnectionStatesForTests() {
  requestSeq += 1;
  updatedDuringReload = {};
  clearedDuringReload = new Set();
  snapshot = EMPTY;
}
