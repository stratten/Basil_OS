import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteGraphEntity, removeEntityFromPensieve, restoreEntityToPensieve } from '@shared/graph/entityGraphApi';
import { deleteRecordBehind, setRecordArchived } from '../../recordEditAdapters';
import { resolveEditTarget } from '../../resolveEditTarget';
import {
  archiveRecordNode,
  archiveTaskNode,
  deleteRecordNode,
  deleteTaskNode,
  isArchivableRecord,
  isTaskNodeRunning,
  nodeRemovalKind,
  recordNounFor,
  removeGraphOnlyNode,
  restoreGraphOnlyNode,
} from '../nodeRemoval';

vi.mock('@shared/graph/entityGraphApi', () => ({
  deleteGraphEntity: vi.fn(),
  removeEntityFromPensieve: vi.fn(),
  restoreEntityToPensieve: vi.fn(),
}));
vi.mock('../../recordEditAdapters', () => ({ deleteRecordBehind: vi.fn(), setRecordArchived: vi.fn() }));
vi.mock('../../resolveEditTarget', () => ({ resolveEditTarget: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('nodeRemovalKind', () => {
  it('treats an agent task as a task, a mirrored record as a record, and an item that exists only in the graph as a graph item', () => {
    expect(nodeRemovalKind({ entityType: 'agent_task', sourceRecordId: 'root-1' })).toBe('agent_task');
    for (const entityType of ['todo', 'checklist_item', 'meeting', 'conversation']) {
      expect(nodeRemovalKind({ entityType, sourceRecordId: 'rec-1' })).toBe('record');
    }
    expect(nodeRemovalKind({ entityType: 'topic', sourceRecordId: null })).toBe('graph_entity');
    expect(nodeRemovalKind({ entityType: 'contact' })).toBe('graph_entity');
    expect(nodeRemovalKind({ entityType: 'external_record', sourceRecordId: null })).toBe('graph_entity');
  });

  it('offers nothing for a record or a task whose node has no source record', () => {
    for (const entityType of ['todo', 'checklist_item', 'meeting', 'conversation', 'agent_task']) {
      expect(nodeRemovalKind({ entityType, sourceRecordId: null })).toBeNull();
    }
  });
});

describe('record helpers', () => {
  it('names each record on its buttons, and archives only a checklist item', () => {
    expect(recordNounFor('checklist_item')).toBe('item');
    expect(recordNounFor('todo')).toBe('To-Do');
    expect(recordNounFor('meeting')).toBe('meeting');
    expect(recordNounFor('conversation')).toBe('conversation');
    expect(recordNounFor('something_else')).toBe('item');
    expect(isArchivableRecord('checklist_item')).toBe(true);
    for (const entityType of ['todo', 'meeting', 'conversation', 'agent_task', 'topic']) {
      expect(isArchivableRecord(entityType)).toBe(false);
    }
  });
});

describe('record and graph-only requests', () => {
  const target = { entityId: 'n1', entityType: 'checklist_item', displayName: 'Send it', record: { source_record_id: 'item-1', revision: 3 } } as never;

  it('loads the record fresh and archives, restores, or deletes it through the adapters', async () => {
    vi.mocked(resolveEditTarget).mockResolvedValue(target);
    await archiveRecordNode({ id: 'n1' }, true);
    await archiveRecordNode({ id: 'n1' }, false);
    await deleteRecordNode({ id: 'n1' });
    expect(resolveEditTarget).toHaveBeenCalledTimes(3);
    expect(resolveEditTarget).toHaveBeenCalledWith('n1');
    expect(setRecordArchived).toHaveBeenNthCalledWith(1, target, true);
    expect(setRecordArchived).toHaveBeenNthCalledWith(2, target, false);
    expect(deleteRecordBehind).toHaveBeenCalledWith(target);
  });

  it('changes nothing when the record cannot be loaded', async () => {
    vi.mocked(resolveEditTarget).mockRejectedValue(new Error('Could not load this item. Try again in a moment.'));
    await expect(deleteRecordNode({ id: 'n1' })).rejects.toThrow('Could not load this item');
    await expect(archiveRecordNode({ id: 'n1' }, true)).rejects.toThrow('Could not load this item');
    expect(deleteRecordBehind).not.toHaveBeenCalled();
    expect(setRecordArchived).not.toHaveBeenCalled();
  });

  it('hides and restores a graph-only item without deleting it', async () => {
    vi.mocked(removeEntityFromPensieve).mockResolvedValue({ removed: true } as never);
    vi.mocked(restoreEntityToPensieve).mockResolvedValue({ restored: true } as never);
    await removeGraphOnlyNode({ id: 'n1' });
    await restoreGraphOnlyNode({ id: 'n1' });
    expect(removeEntityFromPensieve).toHaveBeenCalledWith('n1');
    expect(restoreEntityToPensieve).toHaveBeenCalledWith('n1');
    expect(deleteGraphEntity).not.toHaveBeenCalled();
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
