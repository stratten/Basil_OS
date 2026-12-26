import { describe, expect, it } from 'vitest';
import { buildConstellationScene } from '../../constellation/constellationScene';
import { computeNodeForm, computeNodeTone, resolveHubEntityTypes } from '../../constellation/constellationNodeModel';
import { edgeOfLink, listEdgesOf, listItemFromLink, listItemFromNode, listItemsById, neighborhoodOf } from '../listItems';
import { makeLink, makeNode, makeResult } from './listFixtures';

const ITEM_FIELDS = [
  'id', 'entityType', 'displayName', 'sourceRecordId', 'ownerSessionId', 'canonicalKey', 'workState', 'waitingOnUser',
  'pendingAgentAction', 'paused', 'unread', 'decisionStaged', 'decisionPending', 'priorityNum', 'severityNum', 'effortNum', 'dueAt',
  'lastSyncedAt', 'lastActivityMs', 'nextFollowUpMs', 'isOpen', 'openUrl', 'summary', 'isFinished',
  'hasLocalWorkLinks', 'isOverdue', 'isStaleExternal', 'attributes',
] as const;

const LINK_FIELDS = [
  'id', 'entityType', 'displayName', 'sourceRecordId', 'ownerSessionId', 'canonicalKey', 'workState', 'waitingOnUser',
  'priorityNum', 'severityNum', 'effortNum', 'dueAt', 'summary', 'nextFollowUpMs', 'isOpen', 'isFinished', 'attributes',
] as const;

describe('listItemFromNode', () => {
  it('builds the same item the map builds for every returned item', () => {
    const nodes = [
      makeNode({ priority_num: 2, attributes: { region: 'EU' }, last_synced_at: '2026-03-02T00:00:00Z' }),
      makeNode({
        id: 'n2',
        entity_type: 'agent_task',
        display_name: 'Plan the launch',
        work_state: 'in_progress',
        waiting_on_user: false,
        decision_pending: false,
        source_record_id: 'task-1',
        has_local_work_links: true,
        links: [makeLink({ edge_id: 'e-in', direction: 'incoming', entity_id: 'n1', entity_type: 'checklist_item', display_name: 'Approve the budget', work_state: 'waiting_user' })],
      }),
      makeNode({
        id: 'n3',
        entity_type: 'todo',
        display_name: 'Old to-do',
        work_state: 'done',
        waiting_on_user: false,
        decision_pending: false,
        decision_staged: true,
        is_overdue: true,
        is_stale_external: true,
        due_at: '2026-01-01',
        open_url: 'https://example.com/todo',
        next_follow_up_at: '2026-03-05T09:00:00Z',
      }),
    ];
    const result = makeResult(nodes);
    const scene = buildConstellationScene(result, { mode: 'clusters' });
    const hubs = resolveHubEntityTypes(result);
    for (const raw of nodes) {
      const fromMap = scene.nodes.find((candidate) => candidate.id === raw.id);
      expect(fromMap, `scene has ${raw.id}`).toBeTruthy();
      const item = listItemFromNode(raw, hubs);
      for (const field of ITEM_FIELDS) {
        expect(item[field], `${raw.id}.${field}`).toEqual(fromMap![field]);
      }
      const tone = computeNodeTone(
        { entityType: raw.entity_type, waitingOnUser: raw.waiting_on_user, severityNum: raw.severity_num, priorityNum: raw.priority_num, workState: raw.work_state },
        hubs,
      );
      expect(item.tone).toBe(tone);
      expect(item.form).toBe(computeNodeForm(raw.entity_type, tone));
    }
  });

  it('counts a finished task as open while an item that belongs to it is still open', () => {
    const task = makeNode({
      id: 'task',
      entity_type: 'agent_task',
      work_state: 'done',
      waiting_on_user: false,
      decision_pending: false,
      links: [makeLink({ entity_id: 'step', entity_type: 'checklist_item', display_name: 'Step', work_state: 'open' })],
    });
    expect(listItemFromNode(task, new Set()).isOpen).toBe(true);
    expect(listItemFromNode({ ...task, links: [] }, new Set()).isOpen).toBe(false);
  });

  it('gives every item inert layout values and keeps it out of the hub set', () => {
    const item = listItemFromNode(makeNode(), new Set());
    expect(item).toMatchObject({ ring: 3, radius: 14, x: 0, y: 0, x3d: 0, y3d: 0, z3d: 0, isFocal: false, isVirtualHub: false });
  });
});

describe('listItemFromLink', () => {
  it('builds the same stand-in the map builds for a linked item the view did not return', () => {
    const link = makeLink({ entity_id: 'ext-1', entity_type: 'topic', display_name: 'Launch topic', work_state: null, canonical_key: 'topic:launch' });
    const result = makeResult([makeNode({ links: [link] })], { spec: { title: 'All', layout: 'grouped_cards', entity_types: [], group_by_mode: 'work_state' } });
    const fromMap = buildConstellationScene(result, { mode: 'clusters' }).nodes.find((candidate) => candidate.id === 'ext-1');
    expect(fromMap).toBeTruthy();
    const item = listItemFromLink(link, resolveHubEntityTypes(result));
    for (const field of LINK_FIELDS) {
      expect(item[field], `ext-1.${field}`).toEqual(fromMap![field]);
    }
  });

  it('marks a waiting linked task as waiting on the user and a finished one as finished', () => {
    const waiting = listItemFromLink(makeLink({ entity_type: 'agent_task', waiting_on_user: true, work_state: 'waiting_user' }), new Set());
    expect(waiting.waitingOnUser).toBe(true);
    const done = listItemFromLink(makeLink({ entity_type: 'agent_task', work_state: 'done' }), new Set());
    expect(done.isFinished).toBe(true);
    expect(done.isOpen).toBe(false);
  });
});

describe('edges and neighborhoods', () => {
  it('maps link direction and falls back to a generated edge id', () => {
    const base = { edge_type: 'belongs_to', state: '', entity_type: 'topic', display_name: 'T' };
    expect(edgeOfLink('a', { ...base, edge_id: 'e1', direction: 'outgoing', entity_id: 'b' })).toEqual({
      id: 'e1', fromId: 'a', toId: 'b', edgeType: 'belongs_to', state: 'active', reason: '', recordBacked: false,
    });
    expect(edgeOfLink('a', { ...base, edge_id: '', direction: 'incoming', entity_id: 'b', reason: 'because' })).toEqual({
      id: 'b:a:belongs_to', fromId: 'b', toId: 'a', edgeType: 'belongs_to', state: 'active', reason: 'because', recordBacked: false,
    });
  });

  it('drops a link from an item to itself', () => {
    expect(edgeOfLink('a', makeLink({ entity_id: 'a' }))).toBeNull();
  });

  it('lists each edge once even when both ends list it', () => {
    const a = makeNode({ id: 'a', links: [makeLink({ edge_id: 'shared', direction: 'outgoing', entity_id: 'b' })] });
    const b = makeNode({ id: 'b', links: [makeLink({ edge_id: 'shared', direction: 'incoming', entity_id: 'a' })] });
    expect(listEdgesOf([a, b])).toHaveLength(1);
    expect(listEdgesOf([makeNode({ links: undefined })])).toEqual([]);
  });

  it('puts returned items and stand-ins on the other end of an item\'s links, once each', () => {
    const hubs = new Set<string>();
    const raw = makeNode({
      id: 'a',
      links: [
        makeLink({ edge_id: 'e-b', entity_id: 'b', entity_type: 'agent_task', display_name: 'B' }),
        makeLink({ edge_id: 'e-x', entity_id: 'x', display_name: 'X' }),
        makeLink({ edge_id: 'e-x', entity_id: 'x', display_name: 'X' }),
      ],
    });
    const other = makeNode({ id: 'b', entity_type: 'agent_task', display_name: 'B' });
    const items = listItemsById([raw, other], hubs);
    const neighborhood = neighborhoodOf(raw, items.get('a')!, items, hubs);
    expect([...neighborhood.nodeById.keys()].sort()).toEqual(['a', 'b', 'x']);
    expect(neighborhood.nodeById.get('b')).toBe(items.get('b'));
    expect(neighborhood.nodeById.get('x')?.displayName).toBe('X');
    expect(neighborhood.edges.map((edge) => edge.id).sort()).toEqual(['e-b', 'e-x']);
  });
});
