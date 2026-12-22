import { describe, expect, it } from 'vitest';
import { buildConstellationScene } from '../constellationScene';
import { groupLinkedItems, spreadBlocks } from '../constellationUnclusteredLayout';
import type { ConstellationEdge, ConstellationNode } from '../constellationTypes';
import type { GraphViewNode, GraphViewResult } from '../../pensieveApi';

const NEWEST = Date.parse('2026-12-20T00:00:00Z');

function link(entityId: string, entityType: string, index: number) {
  return {
    edge_id: `edge-${index}-${entityId}`,
    edge_type: 'derived_from',
    direction: 'outgoing' as const,
    state: 'active',
    entity_id: entityId,
    entity_type: entityType,
    display_name: entityId,
  };
}

function todo(id: string, hoursAgo: number, links: GraphViewNode['links']): GraphViewNode {
  return {
    id,
    entity_type: 'todo',
    display_name: id,
    source_record_id: `${id}-rec`,
    summary: '',
    work_state: 'open',
    waiting_on_user: false,
    owner_session_id: null,
    priority_num: null,
    severity_num: null,
    effort_num: null,
    due_at: null,
    degree: (links ?? []).length,
    attributes: {},
    group_keys: [],
    last_activity_at: new Date(NEWEST - hoursAgo * 3600e3).toISOString(),
    links,
  };
}

function resultOf(nodes: GraphViewNode[], entityTypes: string[]): GraphViewResult {
  return {
    spec: { title: 'View', layout: 'constellation_3d', entity_types: entityTypes, group_by_mode: 'work_state', include_edges: true },
    nodes,
    edges: [],
  } as unknown as GraphViewResult;
}

function connectorLengths(scene: ReturnType<typeof buildConstellationScene>): number[] {
  const byId = new Map(scene.nodes.map((node) => [node.id, node]));
  return scene.edges
    .map((edge) => {
      const from = byId.get(edge.fromId);
      const to = byId.get(edge.toId);
      return from && to ? Math.hypot(from.x - to.x, from.y - to.y) : null;
    })
    .filter((length): length is number => length !== null)
    .sort((a, b) => a - b);
}

describe('connector lengths in Global Clusters', () => {
  it('keeps to-dos next to the meeting and the transcript they were made from, even with more of them than cluster centers', () => {
    // Sixty to-dos, each linked to a meeting and to that meeting's transcript. Before connection-aware placement the longest connector spanned the whole map (about 1190 px) and the median was 435 px.
    const todos = Array.from({ length: 60 }, (_unused, index) => todo(
      `todo-${index}`,
      index,
      [link(`meeting-${index % 10}`, 'meeting', index), link(`transcript-${(index * 3 + 1) % 10}`, 'external_record', index)],
    ));
    const scene = buildConstellationScene(resultOf(todos, ['todo']), { mode: 'clusters' });
    const lengths = connectorLengths(scene);
    expect(lengths.length).toBeGreaterThan(100);
    expect(lengths[Math.floor(lengths.length / 2)]).toBeLessThan(260);
    expect(lengths[lengths.length - 1]).toBeLessThan(400);
  });

  it('draws an item that links to two cluster centers between them instead of beside only one', () => {
    // Sixteen newer agent tasks take every cluster-center slot, so the older shared item is drawn around one of them.
    const tasks = Array.from({ length: 16 }, (_unused, index) => ({
      ...todo(`task-${index}`, index, []),
      entity_type: 'agent_task',
      work_state: 'in_progress',
    }));
    const shared = {
      ...todo('shared-item', 500, [link('task-0', 'agent_task', 1), link('task-5', 'agent_task', 2)]),
      entity_type: 'checklist_item',
    };
    const scene = buildConstellationScene(resultOf([...tasks, shared], ['agent_task', 'checklist_item']), { mode: 'clusters' });
    const byId = new Map(scene.nodes.map((node) => [node.id, node]));
    const item = byId.get('shared-item') as ConstellationNode;
    const first = byId.get('task-0') as ConstellationNode;
    const second = byId.get('task-5') as ConstellationNode;
    expect(item.ring).not.toBe(0);
    const toFirst = Math.hypot(item.x - first.x, item.y - first.y);
    const toSecond = Math.hypot(item.x - second.x, item.y - second.y);
    const between = Math.hypot(first.x - second.x, first.y - second.y);
    // It lies on the way between the two, and is not beside one with the other far off.
    expect(toFirst + toSecond).toBeLessThan(between * 1.15);
    expect(Math.abs(toFirst - toSecond)).toBeLessThan(Math.max(40, between * 0.2));
  });
});

describe('grouping unattached items', () => {
  const at = (id: string) => ({ id }) as ConstellationNode;
  const edge = (fromId: string, toId: string) => ({ id: `${fromId}-${toId}`, fromId, toId }) as ConstellationEdge;

  it('groups linked items together, starts each walk at the most linked item, and keeps unlinked items alone', () => {
    const nodes = ['a', 'b', 'c', 'd', 'e', 'f'].map(at);
    const groups = groupLinkedItems(nodes, [edge('a', 'c'), edge('c', 'e'), edge('c', 'f'), edge('b', 'd')]);
    expect(groups.map((group) => group.map((node) => node.id))).toEqual([['c', 'a', 'e', 'f'], ['b', 'd']]);
    expect(groupLinkedItems([at('x')], [])).toEqual([[at('x')]]);
  });

  it('ignores links to items outside the set and links from an item to itself', () => {
    const groups = groupLinkedItems(['a', 'b'].map(at), [edge('a', 'outside'), edge('b', 'b')]);
    expect(groups.map((group) => group.length)).toEqual([1, 1]);
  });

  it('spreads blocks of different widths apart without overlap and keeps their order', () => {
    const centers = spreadBlocks([0, 0.1, 0.2], [1, 2, 1]);
    const sorted = centers.map((center, index) => ({ center, index })).sort((a, b) => a.center - b.center);
    const widths = [1, 2, 1];
    for (let i = 1; i < sorted.length; i += 1) {
      expect(sorted[i].center - sorted[i - 1].center).toBeGreaterThanOrEqual((widths[sorted[i].index] + widths[sorted[i - 1].index]) / 2 - 1e-6);
    }
  });

  it('fills the circle in order when the blocks need all of it, and handles one or none', () => {
    expect(spreadBlocks([], [])).toEqual([]);
    expect(spreadBlocks([4], [1])[0]).toBeCloseTo(4);
    const full = spreadBlocks([0, 1, 2], [3, 3, 3]);
    expect(new Set(full.map((value) => value.toFixed(4))).size).toBe(3);
  });
});
