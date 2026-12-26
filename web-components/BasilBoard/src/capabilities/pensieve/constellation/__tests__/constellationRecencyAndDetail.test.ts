import { describe, expect, it } from 'vitest';
import { buildConstellationScene } from '../constellationScene';
import { MAX_DETAIL_LEVEL, MIN_DETAIL_LEVEL, clampDetailLevel, detailCapsForLevel, pageLimitForDetailLevel } from '../constellationDetailLevels';
import { compareChosenSort, compareNewestFirst } from '../constellationRanking';
import type { ConstellationNode } from '../constellationTypes';
import type { GraphViewNode, GraphViewNodeLink, GraphViewResult } from '../../pensieveApi';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-21T12:00:00Z');

function isoDaysAgo(days: number): string {
  return new Date(NOW - days * DAY_MS).toISOString();
}

function itemLink(taskId: string, index: number, workState: string, waiting: boolean): GraphViewNodeLink {
  return {
    edge_id: `edge-${taskId}-${index}`,
    edge_type: 'belongs_to',
    direction: 'incoming',
    state: 'active',
    entity_id: `${taskId}-item-${index}`,
    entity_type: 'checklist_item',
    display_name: `${taskId} item ${index}`,
    work_state: workState,
    waiting_on_user: waiting,
  };
}

function agentTask(id: string, activityDaysAgo: number | null, links: GraphViewNodeLink[], workState = 'in_progress'): GraphViewNode {
  return {
    id,
    entity_type: 'agent_task',
    display_name: id,
    source_record_id: `${id}-root`,
    summary: '',
    work_state: workState,
    waiting_on_user: false,
    owner_session_id: `${id}-root`,
    priority_num: null,
    severity_num: null,
    effort_num: null,
    due_at: null,
    degree: links.length,
    attributes: {},
    group_keys: [],
    last_activity_at: activityDaysAgo === null ? null : isoDaysAgo(activityDaysAgo),
    links,
  };
}

function resultOf(nodes: GraphViewNode[]): GraphViewResult {
  return {
    spec: {
      title: 'Agent tasks',
      layout: 'constellation_3d',
      entity_types: ['agent_task'],
      group_by_mode: 'work_state',
      include_edges: true,
    },
    nodes,
    edges: [],
  } as unknown as GraphViewResult;
}

function oldBusyTasks(count: number, itemsEach: number): GraphViewNode[] {
  return Array.from({ length: count }, (_, index) => agentTask(
    `old-${index}`,
    60 + index,
    Array.from({ length: itemsEach }, (_unused, item) => itemLink(`old-${index}`, item, 'waiting_user', true)),
  ));
}

describe('recency ranking in the constellation', () => {
  it('draws a task from three days ago with a few open items ahead of older tasks that have far more', () => {
    const recent = agentTask('recent', 3, Array.from({ length: 5 }, (_unused, item) => itemLink('recent', item, 'waiting_user', true)));
    const scene = buildConstellationScene(resultOf([...oldBusyTasks(30, 50), recent]), { mode: 'clusters' });
    const ids = new Set(scene.nodes.map((node) => node.id));
    expect(scene.nodes.find((node) => node.id === 'recent')?.ring).toBe(0);
    for (let item = 0; item < 5; item += 1) expect(ids.has(`recent-item-${item}`)).toBe(true);
    const oldCenters = scene.nodes.filter((node) => node.id.startsWith('old-') && node.ring === 0);
    expect(oldCenters.length).toBe(detailCapsForLevel(0).macroHubs - 1);
  });

  it('spends the cluster-center slots on the newest tasks, not the busiest', () => {
    const tasks = Array.from({ length: 24 }, (_unused, index) => agentTask(
      `task-${index}`,
      index,
      // Newer tasks have fewer items, so a degree-first ranking would pick the opposite set.
      Array.from({ length: 2 + index }, (_item, item) => itemLink(`task-${index}`, item, 'open', false)),
    ));
    const scene = buildConstellationScene(resultOf(tasks), { mode: 'clusters', detailLevel: 0 });
    const centers = new Set(scene.nodes.filter((node) => node.entityType === 'agent_task' && node.ring === 0).map((node) => node.id));
    expect(centers.size).toBe(detailCapsForLevel(0).macroHubs);
    for (let index = 0; index < detailCapsForLevel(0).macroHubs; index += 1) expect(centers.has(`task-${index}`)).toBe(true);
    expect(centers.has('task-23')).toBe(false);
  });

  it('counts a finished agent task as open while any of its items is still open', () => {
    const finishedWithOpenItem = agentTask('finished-open', 1, [itemLink('finished-open', 0, 'open', false)], 'done');
    const finishedAllDone = agentTask('finished-done', 1, [itemLink('finished-done', 0, 'done', false)], 'done');
    const scene = buildConstellationScene(resultOf([finishedWithOpenItem, finishedAllDone]), { mode: 'clusters' });
    expect(scene.nodes.find((node) => node.id === 'finished-open')?.isOpen).toBe(true);
    expect(scene.nodes.find((node) => node.id === 'finished-done')?.isOpen).toBe(false);
  });

  it('prefers open tasks over finished ones when only some can be centers, then the newer', () => {
    const open = Array.from({ length: 16 }, (_unused, index) => agentTask(`open-${index}`, 40 + index, [itemLink(`open-${index}`, 0, 'open', false)]));
    const finishedNewest = agentTask('finished-new', 0, [itemLink('finished-new', 0, 'done', false)], 'done');
    const scene = buildConstellationScene(resultOf([finishedNewest, ...open]), { mode: 'clusters' });
    expect(scene.nodes.find((node) => node.id === 'finished-new')?.ring).not.toBe(0);
    expect(scene.nodes.find((node) => node.id === 'open-15')?.ring).toBe(0);
  });

  it('keeps working when no activity time is reported, falling back to the loaded order', () => {
    const tasks = [agentTask('a', null, []), agentTask('b', null, [])];
    const scene = buildConstellationScene(resultOf(tasks), { mode: 'clusters' });
    expect(scene.nodes.map((node) => node.id).sort()).toEqual(['a', 'b']);
    expect(scene.nodes.every((node) => node.lastActivityMs === null)).toBe(true);
  });

  it('orders newest first and puts items with no time last', () => {
    const at = (ms: number | null) => ({ lastActivityMs: ms }) as ConstellationNode;
    const sorted = [at(null), at(100), at(300), at(200)].sort(compareNewestFirst).map((node) => node.lastActivityMs);
    expect(sorted).toEqual([300, 200, 100, null]);
  });
});

describe('detail levels keep what is loaded and what is drawn together', () => {
  it('raises every cap with each level and reaches the largest page the server allows', () => {
    for (let level = 1; level <= MAX_DETAIL_LEVEL; level += 1) {
      const lower = detailCapsForLevel(level - 1);
      const higher = detailCapsForLevel(level);
      expect(higher.macroHubs).toBeGreaterThan(lower.macroHubs);
      expect(higher.kidsPerHub).toBeGreaterThan(lower.kidsPerHub);
      expect(higher.unclustered).toBeGreaterThan(lower.unclustered);
      expect(pageLimitForDetailLevel(level)).toBeGreaterThanOrEqual(pageLimitForDetailLevel(level - 1));
    }
    expect(clampDetailLevel(99)).toBe(MAX_DETAIL_LEVEL);
    expect(clampDetailLevel(-3)).toBe(-3);
    expect(clampDetailLevel(-99)).toBe(MIN_DETAIL_LEVEL);
    expect(clampDetailLevel(Number.NaN)).toBe(0);
  });

  it('narrows the map step by step below the default, never below one center with one child, and never asks to load less', () => {
    for (let level = -1; level >= MIN_DETAIL_LEVEL; level -= 1) {
      const wider = detailCapsForLevel(level + 1);
      const narrower = detailCapsForLevel(level);
      expect(narrower.macroHubs).toBeLessThanOrEqual(wider.macroHubs);
      expect(narrower.kidsPerHub).toBeLessThanOrEqual(wider.kidsPerHub);
      expect(narrower.unclustered).toBeLessThanOrEqual(wider.unclustered);
      expect(narrower.macroHubs).toBeGreaterThanOrEqual(1);
      expect(narrower.kidsPerHub).toBeGreaterThanOrEqual(1);
      expect(pageLimitForDetailLevel(level)).toBe(pageLimitForDetailLevel(0));
    }
    expect(detailCapsForLevel(MIN_DETAIL_LEVEL).macroHubs).toBe(1);
    expect(detailCapsForLevel(-1).macroHubs).toBeLessThan(detailCapsForLevel(0).macroHubs);
  });

  it('draws only the newest and most urgent items when narrowed, and fewer at every step', () => {
    const tasks = Array.from({ length: 60 }, (_unused, index) => agentTask(
      `task-${index}`,
      index,
      Array.from({ length: 4 }, (_item, item) => itemLink(`task-${index}`, item, 'open', false)),
    ));
    const drawn: number[] = [];
    for (let level = 0; level >= MIN_DETAIL_LEVEL; level -= 1) {
      const scene = buildConstellationScene(resultOf(tasks), { mode: 'clusters', detailLevel: level });
      drawn.push(scene.nodes.length);
      if (level === -4) {
        const hubs = scene.nodes.filter((node) => node.ring === 0).map((node) => node.id);
        expect(hubs).toContain('task-0');
        expect(hubs).not.toContain('task-59');
      }
    }
    for (let index = 1; index < drawn.length; index += 1) expect(drawn[index]).toBeLessThanOrEqual(drawn[index - 1]);
    expect(drawn[drawn.length - 1]).toBeGreaterThan(0);
    expect(drawn[drawn.length - 1]).toBeLessThan(drawn[0] / 4);
  });

  it('draws more items at a higher level and never reports more drawn than candidates', () => {
    const tasks = Array.from({ length: 60 }, (_unused, index) => agentTask(
      `task-${index}`,
      index,
      Array.from({ length: 4 }, (_item, item) => itemLink(`task-${index}`, item, 'open', false)),
    ));
    const drawn: number[] = [];
    for (let level = 0; level <= MAX_DETAIL_LEVEL; level += 1) {
      const scene = buildConstellationScene(resultOf(tasks), { mode: 'clusters', detailLevel: level });
      expect(scene.nodes.length).toBeLessThanOrEqual(scene.candidateCount ?? 0);
      drawn.push(scene.nodes.length);
    }
    for (let level = 1; level < drawn.length; level += 1) expect(drawn[level]).toBeGreaterThanOrEqual(drawn[level - 1]);
    expect(drawn[MAX_DETAIL_LEVEL]).toBeGreaterThan(drawn[0]);
  });

  it('keeps every drawn item clear of every other when a higher level draws more of them', () => {
    const tasks = Array.from({ length: 48 }, (_unused, index) => agentTask(
      `task-${index}`,
      index,
      Array.from({ length: 30 }, (_item, item) => itemLink(`task-${index}`, item, 'open', false)),
    ));
    const scene = buildConstellationScene(resultOf(tasks), { mode: 'clusters', detailLevel: MAX_DETAIL_LEVEL });
    const centers = scene.nodes.filter((node) => node.entityType === 'agent_task' && node.ring === 0);
    expect(centers.length).toBe(48);
    let tightest = Infinity;
    for (let i = 0; i < scene.nodes.length; i += 1) {
      for (let j = i + 1; j < scene.nodes.length; j += 1) {
        const a = scene.nodes[i];
        const b = scene.nodes[j];
        tightest = Math.min(tightest, Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius);
      }
    }
    expect(tightest).toBeGreaterThan(0);
  });

  it('keeps tasks with nothing linked to them well apart from each other, as the solver is told they are the same kind', () => {
    const lone = Array.from({ length: 6 }, (_unused, index) => agentTask(`lone-${index}`, index, []));
    const scene = buildConstellationScene(resultOf(lone), { mode: 'clusters', detailLevel: 0 });
    expect(scene.nodes.length).toBe(6);
    let closest = Infinity;
    for (let i = 0; i < scene.nodes.length; i += 1) {
      for (let j = i + 1; j < scene.nodes.length; j += 1) {
        const a = scene.nodes[i];
        const b = scene.nodes[j];
        closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius);
      }
    }
    // The usual clear gap between clusters is 30 px; the same-kind cushion adds to it.
    expect(closest).toBeGreaterThan(45);
  });

  it('shows the follow-up clock of a task drawn only from an item link, because a filter left the task itself out of the view', () => {
    const dueAt = '2026-12-22T23:51:32Z';
    const item: GraphViewNode = {
      ...agentTask('item-only', 1, [{
        edge_id: 'edge-parent',
        edge_type: 'belongs_to',
        direction: 'outgoing',
        state: 'active',
        entity_id: 'parent-task',
        entity_type: 'agent_task',
        display_name: 'Parent task',
        work_state: 'in_progress',
        next_follow_up_at: dueAt,
      }]),
      entity_type: 'checklist_item',
    };
    const scene = buildConstellationScene(resultOf([item]), { mode: 'clusters', detailLevel: 0 });
    const parent = scene.nodes.find((node) => node.id === 'parent-task');
    expect(parent?.isVirtualHub).toBe(true);
    expect(parent?.nextFollowUpMs).toBe(new Date(dueAt).getTime());
    const quiet = buildConstellationScene(resultOf([{ ...item, links: [{ ...(item.links ?? [])[0], next_follow_up_at: undefined }] }]), { mode: 'clusters', detailLevel: 0 });
    expect(quiet.nodes.find((node) => node.id === 'parent-task')?.nextFollowUpMs).toBeNull();
  });

  it('lets a focused task show more of its items as the level rises', () => {
    const task = agentTask('big', 1, Array.from({ length: 140 }, (_unused, item) => itemLink('big', item, 'waiting_user', true)));
    const countLinked = (level: number) => buildConstellationScene(resultOf([task]), { mode: 'solar_system', focalNodeId: 'big', detailLevel: level })
      .nodes.filter((node) => node.id !== 'big').length;
    expect(countLinked(0)).toBe(detailCapsForLevel(0).solarDirect);
    expect(countLinked(2)).toBe(detailCapsForLevel(2).solarDirect);
    expect(countLinked(2)).toBeGreaterThan(countLinked(0));
  });
});

describe('a chosen sort decides which items are drawn', () => {
  // Twenty tasks, t0 the oldest (200 days) to t19 the newest (10 days), listed in that order the way the server returns them for "oldest first".
  const oldestFirst = Array.from({ length: 20 }, (_unused, index) => agentTask(`t${index}`, 200 - index * 10, []));
  const centers = (nodes: GraphViewNode[], sortBy: string | null) => {
    const base = resultOf(nodes);
    const result: GraphViewResult = { ...base, spec: { ...base.spec, ...(sortBy ? { sort_by: sortBy, sort_dir: 'asc' as const } : {}) } };
    return buildConstellationScene(result, { mode: 'clusters' }).nodes.filter((node) => node.ring === 0).map((node) => node.id);
  };

  it('draws the oldest items as cluster centers when the sort is oldest first', () => {
    const drawn = centers(oldestFirst, 'activity');
    expect(drawn).toHaveLength(16);
    expect(drawn).toContain('t0');
    expect(drawn).not.toContain('t19');
  });

  it('keeps drawing the newest when no sort is chosen', () => {
    const drawn = centers(oldestFirst, null);
    expect(drawn).toContain('t19');
    expect(drawn).not.toContain('t0');
  });

  it('draws the newest when the sort is newest first', () => {
    const newestFirst = [...oldestFirst].reverse();
    const drawn = centers(newestFirst, 'activity');
    expect(drawn).toContain('t19');
    expect(drawn).not.toContain('t0');
  });

  it('puts an item with no position after every item that has one, and answers null with no sort', () => {
    const at = (rank: number | null) => ({ sortRank: rank }) as ConstellationNode;
    expect([at(null), at(2), at(0), at(1)].sort((a, b) => compareChosenSort(a, b) ?? 0).map((node) => node.sortRank)).toEqual([0, 1, 2, null]);
    expect(compareChosenSort(at(null), at(null))).toBeNull();
  });
});
