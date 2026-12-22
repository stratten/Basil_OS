import { describe, expect, it } from 'vitest';
import { buildConstellationScene } from '../constellationScene';
import type { ForceLayoutMemory } from '../constellationForceLayout';
import type { ConstellationNode } from '../constellationTypes';
import type { GraphViewNode, GraphViewNodeLink, GraphViewResult } from '../../pensieveApi';

const NOW = Date.parse('2026-12-21T12:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;

function link(entityId: string, entityType: string, edgeType: string, direction: 'incoming' | 'outgoing', workState?: string): GraphViewNodeLink {
  return {
    edge_id: `edge-${entityId}-${edgeType}-${direction}`,
    edge_type: edgeType,
    direction,
    state: 'active',
    entity_id: entityId,
    entity_type: entityType,
    display_name: entityId,
    work_state: workState,
  } as GraphViewNodeLink;
}

function task(id: string, daysAgo: number, links: GraphViewNodeLink[]): GraphViewNode {
  return {
    id,
    entity_type: 'agent_task',
    display_name: id,
    source_record_id: `${id}-root`,
    summary: '',
    work_state: 'in_progress',
    waiting_on_user: false,
    owner_session_id: `${id}-root`,
    priority_num: null,
    severity_num: null,
    effort_num: null,
    due_at: null,
    degree: links.length,
    attributes: {},
    group_keys: [],
    last_activity_at: new Date(NOW - daysAgo * DAY_MS).toISOString(),
    links,
  };
}

/** A task with `count` open checklist items that belong to it, each of which also relates to every shared topic given. */
function taskWithItems(id: string, daysAgo: number, count: number, topics: string[]): GraphViewNode {
  const links: GraphViewNodeLink[] = [];
  for (let index = 0; index < count; index += 1) {
    links.push(link(`${id}-item-${index}`, 'checklist_item', 'belongs_to', 'incoming', 'open'));
  }
  for (const topic of topics) links.push(link(topic, 'topic', 'about', 'outgoing'));
  return task(id, daysAgo, links);
}

/** The shared topics are linked from the items too, as the real graph does when an item is about a topic. */
function resultOf(tasks: GraphViewNode[], itemTopics: Record<string, string[]>): GraphViewResult {
  const items: GraphViewNode[] = [];
  for (const [itemId, topics] of Object.entries(itemTopics)) {
    items.push({
      ...task(itemId, 1, topics.map((topic) => link(topic, 'topic', 'about', 'outgoing'))),
      entity_type: 'checklist_item',
      work_state: 'open',
    });
  }
  return {
    spec: { title: 'Open work', layout: 'constellation_3d', entity_types: ['agent_task', 'checklist_item'], group_by_mode: 'work_state', include_edges: true },
    nodes: [...tasks, ...items],
    edges: [],
  } as unknown as GraphViewResult;
}

function distance(a: ConstellationNode, b: ConstellationNode): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

describe('items are drawn around the task they belong to', () => {
  it('keeps every item beside its own task even when it also relates to a topic that other tasks share', () => {
    const topics = ['topic-a', 'topic-b'];
    const tasks = Array.from({ length: 6 }, (_unused, index) => taskWithItems(`task-${index}`, index, 12, topics));
    const itemTopics: Record<string, string[]> = {};
    for (const owner of tasks) for (let item = 0; item < 12; item += 1) itemTopics[`${owner.id}-item-${item}`] = topics;
    const scene = buildConstellationScene(resultOf(tasks, itemTopics), { mode: 'clusters' });
    const byId = new Map(scene.nodes.map((node) => [node.id, node]));
    const centers = scene.nodes.filter((node) => node.ring === 0);
    let checked = 0;
    for (const owner of tasks) {
      const center = byId.get(owner.id) as ConstellationNode;
      expect(center.ring).toBe(0);
      for (let item = 0; item < 12; item += 1) {
        const member = byId.get(`${owner.id}-item-${item}`);
        if (!member) continue;
        checked += 1;
        const own = distance(member, center);
        expect(own).toBeLessThan(140);
        for (const other of centers) if (other.id !== owner.id) expect(own).toBeLessThan(distance(member, other));
      }
    }
    expect(checked).toBeGreaterThan(40);
  });

  it('keeps a task that owns open work as a cluster center ahead of a newer topic and task without items, and its items around it', () => {
    const quiet = Array.from({ length: 20 }, (_unused, index) => task(`quiet-${index}`, 0, []));
    const busy = taskWithItems('busy', 30, 10, ['topic-a']);
    const itemTopics: Record<string, string[]> = {};
    for (let item = 0; item < 10; item += 1) itemTopics[`busy-item-${item}`] = ['topic-a'];
    const scene = buildConstellationScene(resultOf([...quiet, busy], itemTopics), { mode: 'clusters' });
    const byId = new Map(scene.nodes.map((node) => [node.id, node]));
    const center = byId.get('busy') as ConstellationNode;
    expect(center.ring).toBe(0);
    const members = Array.from({ length: 10 }, (_unused, item) => byId.get(`busy-item-${item}`)).filter((node): node is ConstellationNode => Boolean(node));
    expect(members.length).toBeGreaterThan(5);
    for (const member of members) expect(distance(member, center)).toBeLessThan(140);
  });

  it('puts an item whose task is not a center beside that task, not beside a topic it merely mentions', () => {
    const tasks = Array.from({ length: 24 }, (_unused, index) => taskWithItems(`task-${index}`, index, 3, [`topic-${index % 3}`]));
    const itemTopics: Record<string, string[]> = {};
    for (const owner of tasks) for (let item = 0; item < 3; item += 1) itemTopics[`${owner.id}-item-${item}`] = [`topic-${(Number(owner.id.split('-')[1]) + 1) % 3}`];
    const scene = buildConstellationScene(resultOf(tasks, itemTopics), { mode: 'clusters' });
    const byId = new Map(scene.nodes.map((node) => [node.id, node]));
    const centers = scene.nodes.filter((node) => node.ring === 0);
    const demoted = byId.get('task-23') as ConstellationNode;
    expect(demoted.ring).not.toBe(0);
    let checked = 0;
    for (let item = 0; item < 3; item += 1) {
      const member = byId.get(`task-23-item-${item}`);
      if (!member) continue;
      checked += 1;
      const own = distance(member, demoted);
      expect(own).toBeLessThan(100);
      for (const center of centers) expect(own).toBeLessThan(distance(member, center));
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('draws the three items of a task that is not linked to anything else beside it, however crowded the map is', () => {
    const quiet = Array.from({ length: 30 }, (_unused, index) => taskWithItems(`busy-${index}`, index + 1, 4, []));
    const lone = taskWithItems('lone', 0, 3, []);
    const scene = buildConstellationScene(resultOf([...quiet, lone], {}), { mode: 'clusters' });
    const byId = new Map(scene.nodes.map((node) => [node.id, node]));
    const center = byId.get('lone') as ConstellationNode;
    expect(center).toBeDefined();
    for (let item = 0; item < 3; item += 1) {
      const member = byId.get(`lone-item-${item}`);
      if (member) expect(distance(member, center)).toBeLessThan(120);
    }
  });

  it('moves the map only slightly when an item goes away, a task appears, or more is shown, because the next layout starts from the last', () => {
    const build = (removedItem: string | null, extraTask: boolean, level: number, previous: ForceLayoutMemory | null | undefined) => {
      const tasks = Array.from({ length: 24 }, (_unused, index) => {
        const base = taskWithItems(`task-${index}`, index + 1, 6, []);
        if (removedItem === null) return base;
        return { ...base, links: (base.links ?? []).filter((entry) => entry.entity_id !== removedItem) };
      });
      if (extraTask) tasks.push(taskWithItems('task-new', 0, 3, []));
      return buildConstellationScene(resultOf(tasks, {}), { mode: 'clusters', detailLevel: level, previousLayout: previous });
    };
    const first = build(null, false, 0, null);
    const positionsOf = (scene: ReturnType<typeof build>) => new Map(scene.nodes.map((node) => [node.id, node] as const));
    const before = positionsOf(first);
    for (const next of [build('task-3-item-2', false, 0, first.layoutMemory), build(null, true, 0, first.layoutMemory), build(null, false, 1, first.layoutMemory)]) {
      let largest = 0;
      let compared = 0;
      for (const [id, node] of positionsOf(next)) {
        const old = before.get(id);
        if (!old) continue;
        compared += 1;
        largest = Math.max(largest, distance(node, old));
      }
      expect(compared).toBeGreaterThan(30);
      expect(next.nodes.length).not.toBe(first.nodes.length);
      // A new task among many of the same kind makes room for itself and its cushion, so one neighbor can shift by about 140 px on a map 630 px across; a reshuffle would move nodes by several hundred.
      expect(largest).toBeLessThan(160);
    }
    expect(positionsOf(build(null, false, 0, first.layoutMemory)).get('task-3')).toMatchObject({ x: before.get('task-3')?.x, y: before.get('task-3')?.y });
  });
});
