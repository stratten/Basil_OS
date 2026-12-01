import { useSyncExternalStore } from 'react';
import * as api from '../services/api';
import { wsManager } from '../services/websocket';

/** A running Agent Task that is waiting before it checks again. */
export interface AgentWait {
  /** Absolute resume time in epoch milliseconds, so every client counts down to the same instant. */
  resumeAtMs: number;
  reason: string;
}

export type AgentWaitsByTask = Readonly<Record<string, AgentWait>>;

const EMPTY: AgentWaitsByTask = Object.freeze({});

let snapshot: AgentWaitsByTask = EMPTY;
let requestSeq = 0;
/** What events reported while the latest reload was in flight, so the reload's answer cannot undo a start or finish that happened after the backend produced it. */
let startedDuringReload: Record<string, AgentWait> = {};
let finishedDuringReload = new Set<string>();
let detach: (() => void) | null = null;
const listeners = new Set<() => void>();

function publish(next: AgentWaitsByTask) {
  snapshot = next;
  listeners.forEach(listener => listener());
}

/** Ask the backend which waits are in progress. A window opened or reconnected mid-wait never saw the start event, so without this it would show no countdown for the rest of the wait. The latest request wins. */
export async function refreshAgentWaits(): Promise<void> {
  if (!api.isApiReady()) return;
  const seq = ++requestSeq;
  startedDuringReload = {};
  finishedDuringReload = new Set();
  try {
    const response = await api.getActiveAgentWaits();
    if (seq !== requestSeq) return;
    const next: Record<string, AgentWait> = {};
    for (const item of response.waits ?? []) {
      if (item.agent_task_id && Number.isFinite(item.resume_at_epoch_ms)) {
        next[item.agent_task_id] = { resumeAtMs: item.resume_at_epoch_ms, reason: item.reason ?? '' };
      }
    }
    Object.assign(next, startedDuringReload);
    finishedDuringReload.forEach(taskId => { delete next[taskId]; });
    publish(next);
  } catch (error) {
    if (seq === requestSeq) console.warn('[AgentWaits] Failed to load active waits:', error);
  }
}

function applyEvent(event: { event_type: string; [key: string]: unknown }) {
  const taskId = typeof event.wait_task_id === 'string' ? event.wait_task_id : '';
  if (!taskId) return;
  if (event.event_type === 'agent_wait_started') {
    const resumeAtMs = Number(event.resume_at_epoch_ms);
    if (!Number.isFinite(resumeAtMs)) return;
    const wait = { resumeAtMs, reason: typeof event.reason === 'string' ? event.reason : '' };
    startedDuringReload[taskId] = wait;
    finishedDuringReload.delete(taskId);
    publish({ ...snapshot, [taskId]: wait });
  } else if (event.event_type === 'agent_wait_finished' || event.event_type === 'agent_task_canceled') {
    delete startedDuringReload[taskId];
    finishedDuringReload.add(taskId);
    if (!(taskId in snapshot)) return;
    const next = { ...snapshot };
    delete next[taskId];
    publish(next);
  }
}

function attach() {
  const stopEvents = wsManager.subscribe(event => {
    if (event.event_type === 'agent_wait_started' || event.event_type === 'agent_wait_finished') {
      applyEvent(event);
    } else if (event.event_type === 'agent_task_canceled' && typeof event.agent_task_id === 'string') {
      applyEvent({ ...event, wait_task_id: event.agent_task_id });
    }
  });
  // A wait that ended while the socket was down never delivers its finish event, so a reconnect drops every countdown and then asks the backend which waits are really still running.
  const stopConnect = wsManager.onConnect(() => {
    if (snapshot !== EMPTY) publish(EMPTY);
    void refreshAgentWaits();
  });
  detach = () => {
    stopEvents();
    stopConnect();
  };
  void refreshAgentWaits();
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

/** The in-run wait for one Agent Task, or undefined when it is not waiting. */
export function useAgentWait(agentTaskId: string | undefined): AgentWait | undefined {
  const waits = useSyncExternalStore(subscribe, () => snapshot, () => EMPTY);
  return agentTaskId ? waits[agentTaskId] : undefined;
}

/** Test helper: drop all cached state. */
export function resetAgentWaitsForTests() {
  requestSeq += 1;
  startedDuringReload = {};
  finishedDuringReload = new Set();
  snapshot = EMPTY;
}
