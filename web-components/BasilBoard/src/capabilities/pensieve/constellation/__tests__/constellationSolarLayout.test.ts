import { describe, expect, it } from 'vitest';
import { buildConstellationScene } from '../constellationScene';
import { ORBITAL_RINGS } from '../constellationNodeModel';
import type { GraphViewNode, GraphViewResult } from '../../pensieveApi';

const WORLD_SCALE = 0.045;
const MAX_LATITUDE = (40 * Math.PI) / 180;

function makeNode(id: string, overrides: Partial<GraphViewNode> = {}): GraphViewNode {
  return {
    id,
    entity_type: 'checklist_item',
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
    degree: 1,
    attributes: {},
    group_keys: ['open'],
    links: [],
    ...overrides,
  };
}

function link(edgeId: string, entityId: string, entityType = 'agent_task') {
  return { edge_id: edgeId, edge_type: 'belongs_to', direction: 'outgoing' as const, state: 'active', entity_id: entityId, entity_type: entityType, display_name: entityId };
}

function makeResult(nodes: GraphViewNode[]): GraphViewResult {
  return {
    spec: { title: 'Focus', layout: 'constellation_3d', entity_types: [], group_by_mode: 'work_state', include_edges: true },
    nodes,
    edges: [],
    groups: [],
    stats: { node_count: nodes.length, edge_count: 0, waiting_on_user_count: 0, group_count: 0 },
    coverage_warnings: [],
  };
}

/** A focal task with `count` direct checklist items, each linked to one external record of its own. */
function makeFocusResult(count: number): GraphViewResult {
  const hub = makeNode('task-hub', { entity_type: 'agent_task', display_name: 'Inbox Review' });
  const items = Array.from({ length: count }, (_, idx) => makeNode(`item-${idx}`, {
    waiting_on_user: true,
    work_state: 'waiting_user',
    links: [link(`e-task-${idx}`, 'task-hub'), link(`e-ext-${idx}`, `ext-${idx}`, 'external_record')],
  }));
  return makeResult([hub, ...items]);
}

describe('layoutSolarSystem 3D placement', () => {
  it('places direct neighbors on their ring shell within the latitude band, spread above and below the equator', () => {
    const scene = buildConstellationScene(makeFocusResult(24), { mode: 'solar_system', focalNodeId: 'task-hub' });
    const items = scene.nodes.filter((node) => node.id.startsWith('item-'));
    expect(items).toHaveLength(24);
    for (const item of items) {
      const ringRadius = ORBITAL_RINGS.find((ring) => ring.ring === item.ring)!.radius * WORLD_SCALE;
      const distance = Math.hypot(item.x3d, item.y3d, item.z3d);
      expect(distance).toBeCloseTo(ringRadius, 3);
      expect(Math.abs(Math.asin(item.y3d / distance))).toBeLessThanOrEqual(MAX_LATITUDE + 1e-6);
    }
    expect(items.some((item) => item.y3d > 1)).toBe(true);
    expect(items.some((item) => item.y3d < -1)).toBe(true);
  });

  it('keeps items on the same shell at least the minimum arc apart', () => {
    const scene = buildConstellationScene(makeFocusResult(30), { mode: 'solar_system', focalNodeId: 'task-hub' });
    const items = scene.nodes.filter((node) => node.id.startsWith('item-'));
    const radius = Math.hypot(items[0].x3d, items[0].y3d, items[0].z3d);
    let closest = Infinity;
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        closest = Math.min(closest, Math.hypot(items[i].x3d - items[j].x3d, items[i].y3d - items[j].y3d, items[i].z3d - items[j].z3d));
      }
    }
    // The 36 px minimum arc, allowing for the pull toward linked items on the final pass.
    expect(closest / radius).toBeGreaterThan((36 / (radius / WORLD_SCALE)) * 0.6);
  });

  it('orbits second-hop items around the direct neighbor they connect through, on the side away from the focal item', () => {
    const scene = buildConstellationScene(makeFocusResult(6), { mode: 'solar_system', focalNodeId: 'task-hub' });
    const byId = new Map(scene.nodes.map((node) => [node.id, node]));
    for (let idx = 0; idx < 6; idx += 1) {
      const parent = byId.get(`item-${idx}`)!;
      const moon = byId.get(`ext-${idx}`)!;
      const offset = [moon.x3d - parent.x3d, moon.y3d - parent.y3d, moon.z3d - parent.z3d];
      const moonDistance = Math.hypot(...offset);
      expect(moonDistance).toBeGreaterThan(1.5);
      expect(moonDistance).toBeLessThan(2.2);
      const parentDistance = Math.hypot(parent.x3d, parent.y3d, parent.z3d);
      expect(Math.hypot(moon.x3d, moon.y3d, moon.z3d)).toBeGreaterThan(parentDistance);
    }
  });

  it('fans several moons of one parent apart instead of stacking them', () => {
    const hub = makeNode('task-hub', { entity_type: 'agent_task' });
    const parent = makeNode('item-parent', { links: [link('e-parent', 'task-hub')] });
    const moons = Array.from({ length: 5 }, (_, idx) => makeNode(`moon-${idx}`, { links: [link(`e-moon-${idx}`, 'item-parent', 'checklist_item')] }));
    const scene = buildConstellationScene(makeResult([hub, parent, ...moons]), { mode: 'solar_system', focalNodeId: 'task-hub' });
    const placed = scene.nodes.filter((node) => node.id.startsWith('moon-'));
    expect(placed).toHaveLength(5);
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        expect(Math.hypot(placed[i].x3d - placed[j].x3d, placed[i].y3d - placed[j].y3d, placed[i].z3d - placed[j].z3d)).toBeGreaterThan(0.5);
      }
    }
  });

  it('produces the same positions for the same input', () => {
    const first = buildConstellationScene(makeFocusResult(12), { mode: 'solar_system', focalNodeId: 'task-hub' });
    const second = buildConstellationScene(makeFocusResult(12), { mode: 'solar_system', focalNodeId: 'task-hub' });
    expect(second.nodes.map((node) => [node.id, node.x3d, node.y3d, node.z3d])).toEqual(first.nodes.map((node) => [node.id, node.x3d, node.y3d, node.z3d]));
  });
});
