import { describe, expect, it } from 'vitest';
import { solveForceLayout, type ForceLinkSpec, type ForceNodeSpec } from '../constellationForceLayout';

type Points = Map<string, { x: number; y: number }>;

function galaxy(kind: string | undefined): { nodes: ForceNodeSpec[]; links: ForceLinkSpec[] } {
  const nodes: ForceNodeSpec[] = [];
  const links: ForceLinkSpec[] = [];
  for (let c = 0; c < 5; c += 1) {
    nodes.push({ id: `t${c}`, radius: 16, anchorId: null, kind });
    for (let m = 0; m < 12 + c * 3; m += 1) nodes.push({ id: `t${c}m${m}`, radius: 7, anchorId: `t${c}`, kind: kind ? 'checklist_item' : undefined });
  }
  for (let c = 0; c < 5; c += 1) {
    for (let d = c + 1; d < 5; d += 1) links.push({ aId: `t${c}m0`, bId: `t${d}m1` }, { aId: `t${c}`, bId: `t${d}` });
  }
  return { nodes, links };
}

function loneItems(count: number, kind: string | undefined, from = 0): ForceNodeSpec[] {
  return Array.from({ length: count }, (_unused, index) => ({ id: `lone${from + index}`, radius: 11, anchorId: null, kind }));
}

function distanceFromMiddle(positions: Points, id: string): number {
  const point = positions.get(id) as { x: number; y: number };
  return Math.hypot(point.x, point.y);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function pairDistance(positions: Points, a: string, b: string): number {
  const pa = positions.get(a) as { x: number; y: number };
  const pb = positions.get(b) as { x: number; y: number };
  return Math.hypot(pa.x - pb.x, pa.y - pb.y);
}

describe('lone items in the force layout', () => {
  it('places lone items that arrive later next to the map, not far out beyond it', () => {
    const base = galaxy('agent_task');
    const first = solveForceLayout([...base.nodes, ...loneItems(8, 'agent_task')], base.links);
    const grown = [...base.nodes, ...loneItems(28, 'agent_task')];
    const { positions } = solveForceLayout(grown, base.links, first.memory);
    const clusterExtent = Math.max(...base.nodes.map((node) => distanceFromMiddle(positions, node.id)));
    const added = Array.from({ length: 20 }, (_unused, index) => distanceFromMiddle(positions, `lone${8 + index}`));
    expect(median(added)).toBeLessThan(clusterExtent * 1.6);
    expect(Math.max(...added)).toBeLessThan(clusterExtent * 2.4);
  });

  it('keeps unlinked lone items of the same kind comfortably apart', () => {
    const base = galaxy('agent_task');
    const { positions } = solveForceLayout([...base.nodes, ...loneItems(8, 'agent_task')], base.links);
    let closest = Infinity;
    for (let i = 0; i < 8; i += 1) {
      for (let j = i + 1; j < 8; j += 1) closest = Math.min(closest, pairDistance(positions, `lone${i}`, `lone${j}`));
    }
    // Two radii of 11 plus the usual 30 px gap is 52 px; the cushion has to add clear space on top of that.
    expect(closest).toBeGreaterThan(70);
  });

  it('lets two lone items of the same kind sit close when a link joins them, and not otherwise', () => {
    const linked = solveForceLayout(loneItems(2, 'agent_task'), [{ aId: 'lone0', bId: 'lone1' }]);
    const unlinked = solveForceLayout(loneItems(2, 'agent_task'), []);
    expect(pairDistance(unlinked.positions, 'lone0', 'lone1')).toBeGreaterThan(pairDistance(linked.positions, 'lone0', 'lone1') + 15);
  });

  it('adds no cushion between lone items of different kinds', () => {
    const mixed: ForceNodeSpec[] = [
      { id: 'lone0', radius: 11, anchorId: null, kind: 'agent_task' },
      { id: 'lone1', radius: 11, anchorId: null, kind: 'topic' },
    ];
    const same = solveForceLayout(loneItems(2, 'agent_task'), []);
    const different = solveForceLayout(mixed, []);
    expect(pairDistance(different.positions, 'lone0', 'lone1')).toBeLessThan(pairDistance(same.positions, 'lone0', 'lone1') - 15);
  });

  it('behaves as before when no kinds are given, and never overlaps two lone items', () => {
    const base = galaxy(undefined);
    const { positions } = solveForceLayout([...base.nodes, ...loneItems(30, undefined)], base.links);
    for (let i = 0; i < 30; i += 1) {
      for (let j = i + 1; j < 30; j += 1) expect(pairDistance(positions, `lone${i}`, `lone${j}`)).toBeGreaterThan(22);
    }
  });

  it('is deterministic when kinds are present', () => {
    const base = galaxy('agent_task');
    const nodes = [...base.nodes, ...loneItems(12, 'agent_task')];
    expect([...solveForceLayout(nodes, base.links).positions]).toEqual([...solveForceLayout(nodes, base.links).positions]);
  });
});
