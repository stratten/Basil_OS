import { useEffect, useRef } from 'react';
import { getApiBaseUrl } from '../../services/api';

/** What the hook reads of a node: the same fields on a map node and on a list item. */
interface ViewableNode {
  id: string;
  entityType: string;
  sourceRecordId?: string | null;
  unread?: boolean;
}

/** Tells the backend the person has looked at an agent task's chain, which clears its unread flag for good: after a relaunch and in every window. Resolves to whether the backend recorded it. */
export async function markAgentTaskViewed(agentTaskId: string): Promise<boolean> {
  try {
    const response = await fetch(`${getApiBaseUrl()}/api/v1/agent-tasks/viewed/${encodeURIComponent(agentTaskId)}`, { method: 'PUT' });
    return response.ok;
  } catch {
    // The dot stays until the next view, which is better than interrupting the person for a bookkeeping call.
    return false;
  }
}

/** While an agent task with an unread update is selected in the inspector, records that it was viewed and then asks the graph to refresh so the dot goes. Runs again if an update arrives while the task is still selected, because the person is looking at it and an update they can see is not unread. */
export function useMarkViewedWhileSelected(node: ViewableNode | null, onViewed: () => void): void {
  const onViewedRef = useRef(onViewed);
  onViewedRef.current = onViewed;
  const nodeId = node?.id ?? null;
  const taskId = node && node.entityType === 'agent_task' ? (node.sourceRecordId ?? null) : null;
  const unread = Boolean(node?.unread);

  useEffect(() => {
    if (!nodeId || !taskId || !unread) return undefined;
    let canceled = false;
    void markAgentTaskViewed(taskId).then((recorded) => {
      if (recorded && !canceled) onViewedRef.current();
    });
    return () => {
      canceled = true;
    };
  }, [nodeId, taskId, unread]);
}
