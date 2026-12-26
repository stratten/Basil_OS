import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityDetailRecord } from '@shared/graph/entityDetailsApi';
import { RecordConflictError, deleteRecordBehind, saveAliases, saveRecordField, setRecordArchived, type EditTarget } from '../recordEditAdapters';

vi.mock('../../../services/api', () => ({
  getApiBaseUrl: () => 'http://api.test',
  deleteConversation: vi.fn(async () => ({ status: 'success', message: 'deleted' })),
}));
vi.mock('@shared/graph/entityGraphApi', () => ({ updateGraphOnlyEntity: vi.fn(async () => ({})) }));

function target(overrides: Partial<EntityDetailRecord>): EditTarget {
  return {
    entityId: 'entity-1',
    entityType: 'checklist_item',
    displayName: 'Item',
    record: {
      graph_native: false, source_table: 'agent_checklist_items', source_record_id: 'item-1', revision: 3, archived: false,
      root_task_id: 'root-1', removed_from_graph: false, aliases_editable: false, ...overrides,
    },
  };
}

function respond(status: number, body: unknown = {}) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('recordEditAdapters', () => {
  it('saves a checklist field with the held revision to the checklist endpoint', async () => {
    const fetchMock = respond(200);
    await saveRecordField(target({}), 'title', 'New title', {});
    expect(fetchMock).toHaveBeenCalledWith('http://api.test/api/v1/agent-tasks/root-1/checklist/items/item-1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ title: 'New title', expected_revision: 3 }) }));
  });

  it('saves a To-Do field to the To-Do endpoint with the held revision, and a due day as midnight UTC', async () => {
    const fetchMock = respond(200);
    const todo = target({ source_table: 'todo_items', source_record_id: 'todo-1', revision: 4, root_task_id: null });
    await saveRecordField(todo, 'title', 'Renew', {});
    await saveRecordField(todo, 'due_at', '2026-12-31', {});
    await saveRecordField(todo, 'due_at', '', {});
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'http://api.test/api/v1/todos/items/todo-1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ title: 'Renew', expected_revision: 4 }) }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'http://api.test/api/v1/todos/items/todo-1', expect.objectContaining({ body: JSON.stringify({ due_at: '2026-12-31T00:00:00Z', expected_revision: 4 }) }));
    expect(fetchMock).toHaveBeenNthCalledWith(3, 'http://api.test/api/v1/todos/items/todo-1', expect.objectContaining({ body: JSON.stringify({ due_at: null, expected_revision: 4 }) }));
  });

  it('turns a To-Do save that lost a revision race into the conflict error, not the raw response body', async () => {
    respond(409, { detail: 'Conflict on To-Do todo-1', item: { id: 'todo-1', title: 'Changed elsewhere' } });
    const todo = target({ source_table: 'todo_items', source_record_id: 'todo-1', revision: 1, root_task_id: null });
    await expect(saveRecordField(todo, 'title', 'Mine', {})).rejects.toBeInstanceOf(RecordConflictError);
  });

  it('deletes a To-Do against its held revision and reports a stale revision as a conflict', async () => {
    const fetchMock = respond(200, { id: 'todo-1' });
    const todo = target({ source_table: 'todo_items', source_record_id: 'todo-1', revision: 4, root_task_id: null });
    await deleteRecordBehind(todo);
    expect(fetchMock).toHaveBeenCalledWith('http://api.test/api/v1/todos/items/todo-1', expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ expected_revision: 4 }) }));
    respond(409, { detail: 'Conflict on To-Do todo-1' });
    await expect(deleteRecordBehind(todo)).rejects.toBeInstanceOf(RecordConflictError);
  });

  it('turns a 409 into a conflict error the inspector can recognize', async () => {
    respond(409);
    await expect(saveRecordField(target({}), 'title', 'x', {})).rejects.toBeInstanceOf(RecordConflictError);
  });

  it('shows the server reason when a delete is refused', async () => {
    respond(409, { detail: 'Stop the agent first.' });
    await expect(deleteRecordBehind(target({ source_table: 'agent_tasks', source_record_id: 'task-1' }))).rejects.toThrow('Stop the agent first.');
  });

  it('sends all three meeting fields on any meeting edit', async () => {
    const fetchMock = respond(200);
    await saveRecordField(target({ source_table: 'meetings', source_record_id: 'm-1' }), 'purpose', 'Plan', { name: 'Kickoff', purpose: 'Old', participants: ['Dana'] });
    expect(fetchMock).toHaveBeenCalledWith('http://api.test/meetings/m-1', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ name: 'Kickoff', purpose: 'Plan', participants: ['Dana'] }) }));
  });

  it('archives and restores through the right endpoint per type, and refuses types that cannot', async () => {
    const fetchMock = respond(200);
    await setRecordArchived(target({}), true);
    await setRecordArchived(target({ source_table: 'agent_tasks', source_record_id: 'task-1' }), false);
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'http://api.test/api/v1/agent-tasks/root-1/checklist/items/item-1/archive', expect.objectContaining({ body: JSON.stringify({ archived: true }) }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'http://api.test/api/v1/agent-tasks/task-1/unarchive', expect.objectContaining({ method: 'POST' }));
    await expect(setRecordArchived(target({ source_table: 'todo_items', source_record_id: 'todo-1' }), true)).rejects.toThrow('cannot be archived');
  });

  it('refuses a missing record id and an unknown table', async () => {
    await expect(deleteRecordBehind(target({ source_record_id: null }))).rejects.toThrow('no record to delete');
    await expect(deleteRecordBehind(target({ source_table: 'mystery', source_record_id: 'x' }))).rejects.toThrow('cannot be deleted');
  });

  it('sends only the aliases that were added or removed, ignoring case and blanks, and refuses a record that is not graph-only', async () => {
    const graph = await import('@shared/graph/entityGraphApi');
    const topic = target({ graph_native: true, source_table: null, source_record_id: null, aliases_editable: true });
    await saveAliases(topic, ['Acme Corp', 'acme', ' ', 'ACME Inc'], ['Acme', 'Acme Corp.']);
    expect(graph.updateGraphOnlyEntity).toHaveBeenCalledWith('entity-1', { add_aliases: ['Acme Corp', 'ACME Inc'], remove_aliases: ['Acme Corp.'] });
    vi.mocked(graph.updateGraphOnlyEntity).mockClear();
    await saveAliases(topic, ['Acme'], ['acme']);
    expect(graph.updateGraphOnlyEntity).not.toHaveBeenCalled();
    await expect(saveAliases(target({}), ['x'], [])).rejects.toThrow('cannot be edited');
  });
});
