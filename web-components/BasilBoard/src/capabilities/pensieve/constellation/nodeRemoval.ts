import { deleteGraphEntity, removeEntityFromPensieve, restoreEntityToPensieve } from '@shared/graph/entityGraphApi';
import { getApiBaseUrl } from '../../../services/api';
import { deleteRecordBehind, setRecordArchived } from '../recordEditAdapters';
import { resolveEditTarget } from '../resolveEditTarget';
import type { ConstellationNode } from './constellationScene';

/**
 * What removing an item from Pensieve means:
 * - an agent task is a real task, so Archive and Delete act on the task and its follow-ups, and the map follows;
 * - a checklist item, To-Do, meeting, or conversation mirrors a record kept elsewhere, so Delete removes that record for good and its graph node with it, and a checklist item can also be archived;
 * - every other item exists only in the graph (a topic, a person, a custom type, an external record), so Remove from Pensieve hides it and its links without deleting anything, and it can be restored.
 */
export type NodeRemovalKind = 'agent_task' | 'record' | 'graph_entity';

/** Called when an item was archived, deleted, or removed. `message` says which. `undo` is present only when the change can be taken back. */
export type NodeRemovedHandler = (node: ConstellationNode, message: string, undo?: () => Promise<void>) => void;

const RECORD_ENTITY_TYPES: ReadonlySet<string> = new Set(['checklist_item', 'todo', 'meeting', 'conversation']);

const RECORD_NOUNS: Readonly<Record<string, string>> = {
  checklist_item: 'item',
  todo: 'To-Do',
  meeting: 'meeting',
  conversation: 'conversation',
};

export function nodeRemovalKind(node: Pick<ConstellationNode, 'entityType' | 'sourceRecordId'>): NodeRemovalKind | null {
  if (node.entityType === 'agent_task') return node.sourceRecordId ? 'agent_task' : null;
  if (RECORD_ENTITY_TYPES.has(node.entityType)) return node.sourceRecordId ? 'record' : null;
  return 'graph_entity';
}

/** What a mirrored record is called on its buttons: "Delete item", "Delete To-Do", and so on. */
export function recordNounFor(entityType: string): string {
  return RECORD_NOUNS[entityType] ?? 'item';
}

/** Only a checklist item has an Archive in its main UI, so only a checklist item has one here. */
export function isArchivableRecord(entityType: string): boolean {
  return entityType === 'checklist_item';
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

/** Archives or restores a checklist item through the same endpoint its card uses. */
export async function archiveRecordNode(node: Pick<ConstellationNode, 'id'>, archived: boolean): Promise<void> {
  await setRecordArchived(await resolveEditTarget(node.id), archived);
}

/** Deletes the record behind a checklist item, To-Do, meeting, or conversation. The server removes its graph node and links in the same step. */
export async function deleteRecordNode(node: Pick<ConstellationNode, 'id'>): Promise<void> {
  await deleteRecordBehind(await resolveEditTarget(node.id));
}

/** Hides a graph-only item and its links. Nothing is deleted, and neither a sync nor an agent brings it back. */
export async function removeGraphOnlyNode(node: Pick<ConstellationNode, 'id'>): Promise<void> {
  await removeEntityFromPensieve(node.id);
}

export async function restoreGraphOnlyNode(node: Pick<ConstellationNode, 'id'>): Promise<void> {
  await restoreEntityToPensieve(node.id);
}
