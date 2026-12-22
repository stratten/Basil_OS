import { circularMean, normalizeAngle } from './constellationAngularLayout';
import type { ConstellationEdge, ConstellationNode } from './constellationTypes';

const TWO_PI = Math.PI * 2;

/**
 * Splits the items that belong to no cluster into groups of items that link to each other, so each group can be drawn as one run on the outer circle and its connectors stay short.
 * Items within a group follow a depth-first walk that starts at the group's most linked item, which keeps an item next to the items it links to as far as a single circle allows.
 * Groups come back in the order of their most relevant item, and `nodes` is expected to be in relevance order.
 */
export function groupLinkedItems(nodes: readonly ConstellationNode[], edges: readonly ConstellationEdge[]): ConstellationNode[][] {
  const orderOf = new Map(nodes.map((node, index) => [node.id, index] as const));
  const neighbors = new Map<string, string[]>();
  for (const edge of edges) {
    if (!orderOf.has(edge.fromId) || !orderOf.has(edge.toId) || edge.fromId === edge.toId) continue;
    neighbors.set(edge.fromId, [...(neighbors.get(edge.fromId) ?? []), edge.toId]);
    neighbors.set(edge.toId, [...(neighbors.get(edge.toId) ?? []), edge.fromId]);
  }
  const byId = new Map(nodes.map((node) => [node.id, node] as const));
  const degreeOf = (id: string) => new Set(neighbors.get(id) ?? []).size;
  const visited = new Set<string>();
  const groups: ConstellationNode[][] = [];

  const componentOf = (startId: string): string[] => {
    const members: string[] = [];
    const stack = [startId];
    const seen = new Set([startId]);
    while (stack.length > 0) {
      const id = stack.pop() as string;
      members.push(id);
      for (const next of neighbors.get(id) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    return members;
  };

  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    const component = componentOf(node.id);
    component.forEach((id) => visited.add(id));
    const componentSet = new Set(component);
    const start = [...component].sort((a, b) => degreeOf(b) - degreeOf(a) || (orderOf.get(a) ?? 0) - (orderOf.get(b) ?? 0))[0];
    const walked: string[] = [];
    const walkedSet = new Set<string>();
    const walk = (id: string) => {
      walkedSet.add(id);
      walked.push(id);
      const next = [...new Set(neighbors.get(id) ?? [])]
        .filter((candidate) => componentSet.has(candidate) && !walkedSet.has(candidate))
        .sort((a, b) => degreeOf(b) - degreeOf(a) || (orderOf.get(a) ?? 0) - (orderOf.get(b) ?? 0));
      for (const candidate of next) if (!walkedSet.has(candidate)) walk(candidate);
    };
    walk(start);
    groups.push(walked.map((id) => byId.get(id) as ConstellationNode));
  }
  return groups;
}

/**
 * Places blocks of different widths on a circle as close as possible to their desired angles without overlapping, keeping circular order by desired angle.
 * Returns each block's center angle in the same order as `desired`. When the blocks together fill the circle, they keep their order and are spread to fill it exactly.
 */
export function spreadBlocks(desired: readonly number[], widths: readonly number[]): number[] {
  const count = desired.length;
  if (count === 0) return [];
  if (count === 1) return [normalizeAngle(desired[0])];

  const order = desired
    .map((angle, idx) => ({ idx, angle: normalizeAngle(angle) }))
    .sort((a, b) => a.angle - b.angle);
  let cut = 0;
  let widest = -1;
  for (let i = 0; i < count; i += 1) {
    const next = i === count - 1 ? order[0].angle + TWO_PI : order[i + 1].angle;
    if (next - order[i].angle > widest) {
      widest = next - order[i].angle;
      cut = (i + 1) % count;
    }
  }
  const rotated = [...order.slice(cut), ...order.slice(0, cut)];
  const base = rotated[0].angle;
  const wanted = rotated.map((entry) => (entry.angle < base ? entry.angle + TWO_PI : entry.angle));
  const rotatedWidths = rotated.map((entry) => widths[entry.idx]);
  const total = rotatedWidths.reduce((sum, width) => sum + width, 0);

  let placed: number[];
  if (total >= TWO_PI * 0.98) {
    const scale = TWO_PI / total;
    const centers: number[] = [];
    let cursor = 0;
    rotatedWidths.forEach((width) => {
      centers.push(cursor + (width * scale) / 2);
      cursor += width * scale;
    });
    const offset = circularMean(wanted.map((angle, i) => angle - centers[i])) ?? base;
    placed = centers.map((center) => center + offset);
  } else {
    placed = [...wanted];
    for (let pass = 0; pass < 300; pass += 1) {
      let moved = false;
      for (let i = 1; i < count; i += 1) {
        const overlap = (rotatedWidths[i - 1] + rotatedWidths[i]) / 2 - (placed[i] - placed[i - 1]);
        if (overlap > 1e-9) {
          placed[i - 1] -= overlap / 2;
          placed[i] += overlap / 2;
          moved = true;
        }
      }
      const wrapOverlap = (rotatedWidths[count - 1] + rotatedWidths[0]) / 2 - (placed[0] + TWO_PI - placed[count - 1]);
      if (wrapOverlap > 1e-9) {
        placed[count - 1] -= wrapOverlap / 2;
        placed[0] += wrapOverlap / 2;
        moved = true;
      }
      if (!moved) break;
    }
  }

  const result = new Array<number>(count);
  rotated.forEach((entry, i) => {
    result[entry.idx] = normalizeAngle(placed[i]);
  });
  return result;
}
