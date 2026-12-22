import { deleteGraphEntity } from '@shared/graph/entityGraphApi';
import { getApiBaseUrl } from '../../../services/api';
import type { ConstellationNode } from './constellationScene';

/**
 * What removing an item from the map means:
 * - an agent task is a real task, so Archive and Delete act on the task and its follow-ups, and the map follows;
 * - an item that exists only in the graph (a topic, a person, a custom type) is deleted from the graph;
 * - every other kind mirrors a record that lives elsewhere (a to-do, a checklist item, a meeting, a conversation), so deleting its node would not remove it and it would come back. Those offer nothing here.
 */
export type NodeRemovalKind = 'agent_task' | 'graph_entity';

export function nodeRemovalKind(node: Pick<ConstellationNode, 'entityType' | 'sourceRecordId'>): NodeRemovalKind | null {
  if (node.entityType === 'agent_task') return node.sourceRecordId ? 'agent_task' : null;
  return node.sourceRecordId ? null : 'graph_entity';
}

/** An agent task that is running or waiting on the user cannot be archived; the backend refuses it, so the map does not offer it. */
export function isTaskNodeRunning(node: Pick<ConstellationNode, 'workState'>): boolean {
  return node.workState === 'in_progress' || node.workState === 'waiting_user';
}

async function readDetail(response: Response, fallback: string): Promise<Error> {
  try {
    const payload = (await response.json()) as { detail?: unknown; message?: unknown };
    if (typeof payload.detail === 'string' && payload.detail.trim()) return new Error(payload.detail.trim());
    if (typeof payload.message === 'string' && payload.message.trim()) return new Error(payload.message.trim());
  } catch {
    // The status is all there is to go on.
  }
  return new Error(`${fallback} (${response.status})`);
}

export async function archiveTaskNode(node: Pick<ConstellationNode, 'id' | 'sourceRecordId'>): Promise<void> {
  if (!node.sourceRecordId) throw new Error('This task has no record to archive.');
  const response = await fetch(`${getApiBaseUrl()}/api/v1/agent-tasks/${encodeURIComponent(node.sourceRecordId)}/archive`, { method: 'POST' });
  // The task is already gone, so the node is a stale copy that nothing else can remove.
  if (response.status === 404) return deleteGraphEntity(node.id).then(() => undefined);
  if (!response.ok) throw await readDetail(response, 'Could not archive this task');
}

export async function deleteTaskNode(node: Pick<ConstellationNode, 'id' | 'sourceRecordId'>): Promise<void> {
  if (!node.sourceRecordId) throw new Error('This task has no record to delete.');
  const response = await fetch(`${getApiBaseUrl()}/api/v1/agent-tasks/${encodeURIComponent(node.sourceRecordId)}?cascade=true`, { method: 'DELETE' });
  if (response.status === 404) return deleteGraphEntity(node.id).then(() => undefined);
  if (!response.ok) throw await readDetail(response, 'Could not delete this task');
}

export async function deleteGraphOnlyNode(node: Pick<ConstellationNode, 'id'>): Promise<void> {
  await deleteGraphEntity(node.id);
}
