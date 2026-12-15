import { useEffect, useState } from 'react';
import { getActiveAgentTasks } from '../services/api';
import { basilBoardWebSocket } from '../services/websocket';
import type { ActiveAgentTaskSummary } from './types';

/** How long after the first event of a burst the list is read again. A running task sends many events, so the wait is not restarted by each one or a busy task would never be read. */
export const ACTIVE_AGENT_TASKS_REFRESH_MS = 600;

/** The backend's list of running agent tasks, read when the Board opens, again after the socket reconnects, and shortly after any event that names an agent task or says the task list changed. It does not depend on the Agent Tasks tab being mounted, which is the point: the Home board must know about work the tab is not showing. */
export function useActiveAgentTasks(enabled = true): ActiveAgentTaskSummary[] {
  const [tasks, setTasks] = useState<ActiveAgentTaskSummary[]>([]);

  useEffect(() => {
    if (!enabled) {
      setTasks([]);
      return undefined;
    }
    let canceled = false;
    let timer: number | undefined;

    const refresh = () => {
      void getActiveAgentTasks()
        .then((response) => {
          if (canceled) return;
          const next = Array.isArray(response?.agents) ? response.agents : [];
          setTasks((current) => (sameTasks(current, next) ? current : next));
        })
        .catch(() => {
          // Keep the last list; a failed read should not turn the bubble green while work is running.
        });
    };
    const scheduleRefresh = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        refresh();
      }, ACTIVE_AGENT_TASKS_REFRESH_MS);
    };

    refresh();
    const unsubscribeEvents = basilBoardWebSocket.subscribe((event) => {
      if ((event as { session_type?: string }).session_type === 'surface_steering') return;
      if (typeof event.agent_task_id === 'string' || event.event_type === 'agent_tasks_changed') scheduleRefresh();
    });
    const unsubscribeConnect = basilBoardWebSocket.onConnect(refresh);

    return () => {
      canceled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      unsubscribeEvents();
      unsubscribeConnect();
    };
  }, [enabled]);

  return tasks;
}

function sameTasks(a: readonly ActiveAgentTaskSummary[], b: readonly ActiveAgentTaskSummary[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((task, index) => {
    const other = b[index];
    return task.id === other.id
      && task.status === other.status
      && (task.root_task_id ?? null) === (other.root_task_id ?? null)
      && (task.origin_type ?? null) === (other.origin_type ?? null);
  });
}
