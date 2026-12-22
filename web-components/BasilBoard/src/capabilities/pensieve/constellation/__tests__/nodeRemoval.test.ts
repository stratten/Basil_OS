import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteGraphEntity } from '@shared/graph/entityGraphApi';
import { archiveTaskNode, deleteTaskNode, isTaskNodeRunning, nodeRemovalKind } from '../nodeRemoval';

vi.mock('@shared/graph/entityGraphApi', () => ({ deleteGraphEntity: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('nodeRemovalKind', () => {
  it('treats an agent task as a task, and an item that exists only in the graph as a graph item', () => {
    expect(nodeRemovalKind({ entityType: 'agent_task', sourceRecordId: 'root-1' })).toBe('agent_task');
    expect(nodeRemovalKind({ entityType: 'topic', sourceRecordId: null })).toBe('graph_entity');
    expect(nodeRemovalKind({ entityType: 'contact' })).toBe('graph_entity');
  });

  it('offers nothing for a node that mirrors a record kept elsewhere, or a task with no record', () => {
    for (const entityType of ['todo', 'checklist_item', 'meeting', 'conversation']) {
      expect(nodeRemovalKind({ entityType, sourceRecordId: 'rec-1' })).toBeNull();
    }
    expect(nodeRemovalKind({ entityType: 'agent_task', sourceRecordId: null })).toBeNull();
  });
});

describe('isTaskNodeRunning', () => {
  it('is true while the task works or waits on the user', () => {
    expect(isTaskNodeRunning({ workState: 'in_progress' })).toBe(true);
    expect(isTaskNodeRunning({ workState: 'waiting_user' })).toBe(true);
    for (const workState of ['done', 'canceled', 'archived', 'open', null, undefined]) {
      expect(isTaskNodeRunning({ workState })).toBe(false);
    }
  });
});

describe('task requests', () => {
  it('archives and deletes the chain by its root task id', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await archiveTaskNode({ id: 'n1', sourceRecordId: 'root 1' });
    await deleteTaskNode({ id: 'n1', sourceRecordId: 'root 1' });
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/v1\/agent-tasks\/root%201\/archive$/);
    expect(fetchMock.mock.calls[0][1]).toEqual({ method: 'POST' });
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/api\/v1\/agent-tasks\/root%201\?cascade=true$/);
    expect(fetchMock.mock.calls[1][1]).toEqual({ method: 'DELETE' });
  });

  it('reports the backend reason, or the status when there is none, and refuses a task with no record', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ detail: 'Stop the task before archiving it.' }) })
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => { throw new Error('not json'); } }));
    await expect(archiveTaskNode({ id: 'n1', sourceRecordId: 'root-1' })).rejects.toThrow('Stop the task before archiving it.');
    await expect(deleteTaskNode({ id: 'n1', sourceRecordId: 'root-1' })).rejects.toThrow('Could not delete this task (500)');
    await expect(archiveTaskNode({ id: 'n1', sourceRecordId: null })).rejects.toThrow('no record');
  });

  it('removes the stale map node when the task no longer exists, instead of failing', async () => {
    vi.mocked(deleteGraphEntity).mockResolvedValue({ deleted: true, entity_id: 'n1', entity_type: 'agent_task', display_name: 'Gone', edges_deleted: 1 });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({ detail: 'AgentTask root-1 not found' }) }));
    await expect(deleteTaskNode({ id: 'n1', sourceRecordId: 'root-1' })).resolves.toBeUndefined();
    await expect(archiveTaskNode({ id: 'n1', sourceRecordId: 'root-1' })).resolves.toBeUndefined();
    expect(deleteGraphEntity).toHaveBeenCalledTimes(2);
    expect(deleteGraphEntity).toHaveBeenCalledWith('n1');
  });

  it('does not touch the graph when the task request fails for another reason', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ detail: 'Busy' }) }));
    await expect(deleteTaskNode({ id: 'n1', sourceRecordId: 'root-1' })).rejects.toThrow('Busy');
    expect(deleteGraphEntity).not.toHaveBeenCalled();
  });
});
