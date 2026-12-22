import { useCallback, useState } from 'react';
import type { TaskRemovalControls } from '../../components/header/Header';
import * as api from '../../services/api';
import { closeWidget } from '../../services/bridge';
import { agentStore } from '../../store/agentStore';
import type { DisplayableAgentTask } from '../../types';

/** Statuses of a task that is still running or waiting on someone, in the names the live store uses and the names the backend stores. The backend refuses to archive these, and the header offers Pause and Stop for them instead. */
const RUNNING_STATUSES: ReadonlySet<string> = new Set([
  'capturing',
  'routing',
  'processing',
  'awaitingInput',
  'awaiting_user_input',
  'needs_clarification',
  'paused',
]);

/** Whether the open task has stopped, so it can be archived or deleted from its own window. */
export function isRemovableStatus(status: string | undefined | null): boolean {
  return Boolean(status) && !RUNNING_STATUSES.has(String(status));
}

interface Args {
  /** The task shown in the window, or null when none is. */
  source: DisplayableAgentTask | null;
  /** Everything about the surface that decides whether Archive and Delete belong in the header right now. */
  allowed: boolean;
  /** This window shows one task of its own, so it closes when that task is gone. */
  detachedWindow: boolean;
  /** Clears the task from this window's selection, the same way the sidebar does after a delete. */
  onRemoved: (agentTaskId: string) => void;
}

/** Archive and Delete for the task open in this window. Returns undefined while they do not apply. */
export function useTaskRemoval({ source, allowed, detachedWindow, onRemoved }: Args): TaskRemovalControls | undefined {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const taskId = source?.agentTaskId ?? '';
  const rootId = source?.rootTaskId || taskId;

  const finish = useCallback((forgetFromStore: boolean) => {
    if (forgetFromStore) {
      agentStore.removeAgent(taskId);
      if (rootId !== taskId) agentStore.removeAgent(rootId);
    }
    onRemoved(rootId);
    if (detachedWindow) closeWidget();
  }, [detachedWindow, onRemoved, rootId, taskId]);

  const run = useCallback(async (action: () => Promise<unknown>, forgetFromStore: boolean, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      finish(forgetFromStore);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  }, [busy, finish]);

  if (!allowed || !source) return undefined;
  return {
    taskId,
    busy,
    error,
    onArchive: () => void run(() => api.archiveAgentTask(rootId), false, 'Could not archive this task.'),
    onDelete: () => void run(() => api.deleteAgentTask(rootId), true, 'Could not delete this task.'),
    onDismissError: () => setError(null),
  };
}
