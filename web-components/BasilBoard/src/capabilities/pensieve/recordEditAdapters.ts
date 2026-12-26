import { updateGraphOnlyEntity } from '@shared/graph/entityGraphApi';
import type { EntityDetailRecord } from '@shared/graph/entityDetailsApi';
import { deleteConversation, getApiBaseUrl } from '../../services/api';

/** A save that lost a race with another edit. The inspector reloads the details and keeps what the owner typed. */
export class RecordConflictError extends Error {
  constructor(message = 'This changed while you were editing it. The latest version is shown, and what you typed is kept so you can save it again.') {
    super(message);
    this.name = 'RecordConflictError';
  }
}

interface SendOptions {
  method: string;
  body?: unknown;
  /** The request carries an `expected_revision`, so a 409 means it lost a revision race for any method. */
  revisionGuarded?: boolean;
}

async function send<T>(path: string, { method, body, revisionGuarded }: SendOptions): Promise<T> {
  const response = await fetch(`${getApiBaseUrl()}${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (response.status === 409 && (revisionGuarded || method === 'PATCH' || method === 'PUT')) throw new RecordConflictError();
  if (!response.ok) {
    let detail = `The request failed (${response.status}).`;
    try {
      const payload = (await response.json()) as { detail?: unknown; message?: unknown };
      if (typeof payload.detail === 'string' && payload.detail.trim()) detail = payload.detail.trim();
      else if (typeof payload.message === 'string' && payload.message.trim()) detail = payload.message.trim();
    } catch {
      // The status is all there is to go on.
    }
    throw new Error(detail);
  }
  return (await response.json()) as T;
}

export interface EditTarget {
  entityId: string;
  entityType: string;
  displayName: string;
  record: EntityDetailRecord;
}

export type EditValue = string | boolean | string[];

/** Saves one field to the record's own domain endpoint, the same one its main UI uses. Meetings need all three of their fields, so `current` carries the others. */
export async function saveRecordField(target: EditTarget, key: string, value: EditValue, current: Record<string, EditValue>): Promise<void> {
  const { record } = target;
  const recordId = record.source_record_id;
  if (record.graph_native) {
    if (key === 'display_name' || key === 'summary') {
      await updateGraphOnlyEntity(target.entityId, { [key]: String(value) });
      return;
    }
    throw new Error('That field cannot be edited here.');
  }
  if (!recordId) throw new Error('This item has no record to edit.');
  switch (record.source_table) {
    case 'agent_checklist_items': {
      if (!record.root_task_id) throw new Error('This item has no task to edit it through.');
      await send(`/api/v1/agent-tasks/${encodeURIComponent(record.root_task_id)}/checklist/items/${encodeURIComponent(recordId)}`, {
        method: 'PATCH',
        body: { [key]: value, expected_revision: record.revision ?? undefined },
      });
      return;
    }
    case 'todo_items': {
      if (record.revision === null) throw new Error('This To-Do has no revision to save against.');
      // A due date is a calendar day. The To-Do pane stores it as the day at midnight UTC, and clearing it stores null.
      await send(`/api/v1/todos/items/${encodeURIComponent(recordId)}`, {
        method: 'PATCH',
        body: { [key]: key === 'due_at' ? (value === '' ? null : `${String(value)}T00:00:00Z`) : value, expected_revision: record.revision },
      });
      return;
    }
    case 'agent_tasks':
      await send(`/api/v1/agent-tasks/${encodeURIComponent(recordId)}/title`, { method: 'POST', body: { title: String(value) } });
      return;
    case 'conversations':
      await send(`/conversation/${encodeURIComponent(recordId)}/title`, { method: 'PUT', body: { title: String(value) } });
      return;
    case 'meetings': {
      const merged = { ...current, [key]: value };
      await send(`/meetings/${encodeURIComponent(recordId)}`, {
        method: 'PUT',
        body: { name: String(merged.name ?? ''), purpose: String(merged.purpose ?? ''), participants: Array.isArray(merged.participants) ? merged.participants : [] },
      });
      return;
    }
    default:
      throw new Error('This kind of item cannot be edited here.');
  }
}

/** Permanently deletes the record behind a mirrored entity, through the same endpoint the main UI uses. Nothing here refuses for a pending decision; the server still refuses a task or To-Do that has an active agent. */
export async function deleteRecordBehind(target: EditTarget): Promise<void> {
  const { record } = target;
  const recordId = record.source_record_id;
  if (!recordId) throw new Error('This item has no record to delete.');
  switch (record.source_table) {
    case 'agent_checklist_items':
      if (!record.root_task_id) throw new Error('This item has no task to delete it through.');
      await send(`/api/v1/agent-tasks/${encodeURIComponent(record.root_task_id)}/checklist/items/${encodeURIComponent(recordId)}`, { method: 'DELETE' });
      return;
    case 'todo_items':
      if (record.revision === null) throw new Error('This To-Do has no revision to delete against.');
      await send(`/api/v1/todos/items/${encodeURIComponent(recordId)}`, { method: 'DELETE', body: { expected_revision: record.revision }, revisionGuarded: true });
      return;
    case 'agent_tasks':
      await send(`/api/v1/agent-tasks/${encodeURIComponent(recordId)}?cascade=true`, { method: 'DELETE' });
      return;
    case 'conversations':
      await deleteConversation(recordId);
      return;
    case 'meetings':
      await send(`/meetings/${encodeURIComponent(recordId)}`, { method: 'DELETE' });
      return;
    default:
      throw new Error('This kind of item cannot be deleted here.');
  }
}

/** Archive for a checklist item or a task; `archived: false` restores. */
export async function setRecordArchived(target: EditTarget, archived: boolean): Promise<void> {
  const { record } = target;
  const recordId = record.source_record_id;
  if (!recordId) throw new Error('This item has no record to archive.');
  if (record.source_table === 'agent_checklist_items') {
    if (!record.root_task_id) throw new Error('This item has no task to archive it through.');
    await send(`/api/v1/agent-tasks/${encodeURIComponent(record.root_task_id)}/checklist/items/${encodeURIComponent(recordId)}/archive`, {
      method: 'POST',
      body: { archived },
    });
    return;
  }
  if (record.source_table === 'agent_tasks') {
    await send(`/api/v1/agent-tasks/${encodeURIComponent(recordId)}/${archived ? 'archive' : 'unarchive'}`, { method: 'POST' });
    return;
  }
  throw new Error('This kind of item cannot be archived.');
}

/** Clears every message of a conversation but keeps the conversation. */
export async function clearConversationMessages(conversationId: string): Promise<void> {
  await send(`/conversation/${encodeURIComponent(conversationId)}/clear`, { method: 'DELETE' });
}

/** Saves the alias list of a graph-only item as the additions and removals against what is stored now. Comparison ignores case, blanks are dropped, and nothing is sent when nothing changed. */
export async function saveAliases(target: EditTarget, next: string[], current: string[]): Promise<void> {
  if (!target.record.aliases_editable) throw new Error('The aliases of this item cannot be edited here.');
  const clean = Array.from(new Set(next.map(alias => alias.trim()).filter(Boolean)));
  const have = new Set(current.map(alias => alias.toLowerCase()));
  const want = new Set(clean.map(alias => alias.toLowerCase()));
  const add = clean.filter(alias => !have.has(alias.toLowerCase()));
  const remove = current.filter(alias => !want.has(alias.toLowerCase()));
  if (add.length === 0 && remove.length === 0) return;
  await updateGraphOnlyEntity(target.entityId, { add_aliases: add, remove_aliases: remove });
}

export const sendRecordRequest = send;
