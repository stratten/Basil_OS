import { useEffect, useRef } from 'react';
import { wsManager } from '../../services/websocket';
import type { WSEvent } from '../../types';

export type AgentTasksChangeAction = 'archive' | 'unarchive' | 'delete';

/** Chains that something other than this sidebar archived, unarchived or deleted, such as an agent working through a clean-up. */
export interface AgentTasksChange {
  action: AgentTasksChangeAction;
  rootTaskIds: string[];
  taskIds: string[];
}

const ACTIONS: ReadonlySet<string> = new Set(['archive', 'unarchive', 'delete']);

function ids(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : [];
}

/** Reads an `agent_tasks_changed` event, or returns null for any other event or one that names nothing. */
export function parseAgentTasksChange(event: WSEvent): AgentTasksChange | null {
  if (event.event_type !== 'agent_tasks_changed') return null;
  const action = event.action;
  if (typeof action !== 'string' || !ACTIONS.has(action)) return null;
  const rootTaskIds = ids(event.root_task_ids);
  const taskIds = ids(event.task_ids);
  if (rootTaskIds.length === 0 && taskIds.length === 0) return null;
  return { action: action as AgentTasksChangeAction, rootTaskIds, taskIds };
}

/** Calls `onChange` for every such event. The newest callback is always the one called, so it may use current state. */
export function useAgentTasksChanged(onChange: (change: AgentTasksChange) => void): void {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => wsManager.subscribe(event => {
    const change = parseAgentTasksChange(event);
    if (change) latest.current(change);
  }), []);
}
