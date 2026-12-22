import { describe, expect, it } from 'vitest';
import { mergeLayoutMemory, solveForceLayout, type ForceLinkSpec, type ForceNodeSpec } from '../constellationForceLayout';

function cluster(owner: string, memberCount: number, ownerRadius = 25): ForceNodeSpec[] {
  return [
    { id: owner, radius: ownerRadius, anchorId: null },
    ...Array.from({ length: memberCount }, (_unused, index) => ({ id: `${owner}-m${index}`, radius: 10, anchorId: owner })),
  ];
}

function world(clusters: number, perCluster: number): ForceNodeSpec[] {
  return Array.from({ length: clusters }, (_unused, index) => cluster(`c${index}`, perCluster)).flat();
}

function gap(a: ForceNodeSpec, b: ForceNodeSpec, positions: Map<string, { x: number; y: number }>): number {
  const pa = positions.get(a.id) as { x: number; y: number };
  const pb = positions.get(b.id) as { x: number; y: number };
  return Math.hypot(pa.x - pb.x, pa.y - pb.y) - a.radius - b.radius;
}

describe('solveForceLayout', () => {
  it('returns the same positions for the same input', () => {
    const nodes = world(12, 6);
    const first = solveForceLayout(nodes, []);
    const second = solveForceLayout(nodes, []);
    expect([...second.positions]).toEqual([...first.positions]);
  });

  it('keeps every member within reach of its owner and never overlaps two nodes', () => {
    const nodes = world(20, 8);
    const { positions } = solveForceLayout(nodes, []);
    for (const node of nodes) {
      if (node.anchorId === null) continue;
      const own = positions.get(node.id) as { x: number; y: number };
      const owner = positions.get(node.anchorId) as { x: number; y: number };
      expect(Math.hypot(own.x - owner.x, own.y - owner.y)).toBeLessThan(150);
    }
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) expect(gap(nodes[i], nodes[j], positions)).toBeGreaterThan(0);
    }
  });

  it('draws a small task beside its items however many other clusters there are, with no outer boundary', () => {
    const nodes = [...cluster('small', 3), ...world(60, 5)];
    const { positions } = solveForceLayout(nodes, []);
    const owner = positions.get('small') as { x: number; y: number };
    for (let index = 0; index < 3; index += 1) {
      const member = positions.get(`small-m${index}`) as { x: number; y: number };
      expect(Math.hypot(member.x - owner.x, member.y - owner.y)).toBeLessThan(90);
    }
    // Sixty-one clusters fill an area that grows with what they need, not a fixed circle: the farthest is well past the radius the old rings stopped at.
    const farthest = Math.max(...[...positions.values()].map((point) => Math.hypot(point.x, point.y)));
    expect(farthest).toBeGreaterThan(700);
  });

  it('pulls clusters that link to each other together', () => {
    const nodes = world(10, 4);
    const unlinked = solveForceLayout(nodes, []).positions;
    const linked = solveForceLayout(nodes, [{ aId: 'c0', bId: 'c9' }, { aId: 'c0-m1', bId: 'c9-m2' }]).positions;
    const between = (positions: Map<string, { x: number; y: number }>) => {
      const a = positions.get('c0') as { x: number; y: number };
      const b = positions.get('c9') as { x: number; y: number };
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    expect(between(linked)).toBeLessThan(between(unlinked));
  });

  it('reuses the previous positions exactly when nothing about the structure changed', () => {
    const nodes = world(8, 5);
    const first = solveForceLayout(nodes, []);
    const again = solveForceLayout(nodes, [], first.memory);
    expect([...again.positions]).toEqual([...first.positions]);
  });

  it('moves existing nodes only slightly when an item is added, finished, or removed', () => {
    const nodes = world(14, 6);
    const first = solveForceLayout(nodes, []);
    const without = nodes.filter((node) => node.id !== 'c3-m2');
    const removed = solveForceLayout(without, [], first.memory);
    const withExtra = [...nodes, { id: 'c5-extra', radius: 10, anchorId: 'c5' }];
    const added = solveForceLayout(withExtra, [], first.memory);
    for (const result of [removed, added]) {
      let largest = 0;
      for (const [id, point] of result.positions) {
        const before = first.positions.get(id);
        if (!before) continue;
        largest = Math.max(largest, Math.hypot(point.x - before.x, point.y - before.y));
      }
      expect(largest).toBeLessThan(45);
    }
    expect(added.positions.has('c5-extra')).toBe(true);
    expect(removed.positions.has('c3-m2')).toBe(false);
  });

  it('places a new cluster without disturbing the others', () => {
    const nodes = world(10, 4);
    const first = solveForceLayout(nodes, []);
    const next = solveForceLayout([...nodes, ...cluster('fresh', 3)], [], first.memory);
    let largest = 0;
    for (const [id, point] of first.positions) {
      const after = next.positions.get(id) as { x: number; y: number };
      largest = Math.max(largest, Math.hypot(point.x - after.x, point.y - after.y));
    }
    expect(largest).toBeLessThan(90);
    const placed = [...nodes, ...cluster('fresh', 3)];
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) expect(gap(placed[i], placed[j], next.positions)).toBeGreaterThan(0);
    }
  });

  it('tolerates anchors that loop, anchors that are missing, repeated ids, and no nodes', () => {
    const looped: ForceNodeSpec[] = [
      { id: 'a', radius: 20, anchorId: 'b' },
      { id: 'b', radius: 20, anchorId: 'a' },
      { id: 'c', radius: 20, anchorId: 'gone' },
      { id: 'c', radius: 20, anchorId: null },
      { id: 'd', radius: 20, anchorId: 'd' },
    ];
    const links: ForceLinkSpec[] = [{ aId: 'a', bId: 'zzz' }, { aId: 'a', bId: 'a' }];
    const { positions } = solveForceLayout(looped, links);
    expect([...positions.keys()].sort()).toEqual(['a', 'b', 'c', 'd']);
    for (const point of positions.values()) {
      expect(Number.isFinite(point.x)).toBe(true);
      expect(Number.isFinite(point.y)).toBe(true);
    }
    expect(solveForceLayout([], []).positions.size).toBe(0);
  });

  it('ignores remembered positions that are not finite numbers', () => {
    const nodes = world(3, 2);
    const poisoned = { signature: 'old', positions: new Map([['c0', { x: Number.NaN, y: 4 }]]) };
    const { positions } = solveForceLayout(nodes, [], poisoned);
    for (const point of positions.values()) expect(Number.isFinite(point.x + point.y)).toBe(true);
  });

  it('remembers nodes that were hidden for a while when memories are merged', () => {
    const older = { signature: 'a', positions: new Map([['x', { x: 1, y: 2 }], ['y', { x: 3, y: 4 }]]) };
    const latest = { signature: 'b', positions: new Map([['y', { x: 9, y: 9 }]]) };
    const merged = mergeLayoutMemory(older, latest);
    expect(merged.signature).toBe('b');
    expect(merged.positions.get('x')).toEqual({ x: 1, y: 2 });
    expect(merged.positions.get('y')).toEqual({ x: 9, y: 9 });
    expect(mergeLayoutMemory(null, latest)).toBe(latest);
  });
});
