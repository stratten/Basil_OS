/**
 * A small deterministic force layout for the Global Clusters map.
 *
 * Every node has at most one anchor, the thing it is drawn around: a checklist item's task, or an item's cluster center. Nodes with no anchor are roots. Each root and the nodes anchored beneath it form a cluster whose footprint is worked out from what it holds, and clusters move as rigid bodies: they are pulled toward the middle by gravity, pulled toward clusters they share links with, and pushed apart so footprints never overlap. Clusters whose roots are the same kind of thing and share no link also keep a cushion of extra space, so same-kind things spread evenly without crowding. Inside a cluster, members hold a distance from their anchor that grows with their rank (so the most relevant sit closest), turn to face the other clusters they link to, and keep clear of their siblings.
 *
 * There is no outer boundary and no ring: how far a cluster sits from the middle follows from how much room the others need. Everything is deterministic, and a solve can start from the previous result, so adding, removing or finishing an item nudges its neighbors instead of rearranging the map.
 */

import { clampGravity, spacingForGravity } from './constellationGravity';

export interface ForceNodeSpec {
  id: string;
  /** The drawn radius, in layout pixels. */
  radius: number;
  /** The node this one is drawn around, or null for a root. Members of one anchor are ranked by their order in the node list, most relevant first. */
  anchorId: string | null;
  /** What kind of thing this is (its entity type). Two clusters whose roots share a kind and have no link between them keep a cushion of extra space, so same-kind things never crowd each other. */
  kind?: string;
}

export interface ForceLinkSpec {
  aId: string;
  bId: string;
}

export interface ForcePoint {
  x: number;
  y: number;
}

/** What a solve produced, kept so the next solve can start from it. */
export interface ForceLayoutMemory {
  /** Identifies the structure that was solved; an identical structure reuses `positions` as they are. */
  signature: string;
  positions: ReadonlyMap<string, ForcePoint>;
}

export interface ForceLayoutOptions {
  /** See constellationGravity. Defaults to the layout's own spacing. */
  gravity?: number;
}

export interface ForceLayoutResult {
  positions: Map<string, ForcePoint>;
  memory: ForceLayoutMemory;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** Packing slack when estimating the disk a cluster's members need. */
const PACK = 1.22;
const MEMBER_PAD = 7;
const INNER_GAP = 14;
const ANCHOR_CLEARANCE = 8;
const SIBLING_GAP = 5;
/** The clear space kept between the footprints of two clusters. */
const CLUSTER_GAP = 30;
const GRAVITY = 0.04;
/** The least gravity a lone root feels, as a share of what a typical cluster feels. */
const LONE_GRAVITY_FLOOR = 0.6;
/** Extra clear space, beyond the usual gap, that two unlinked clusters of the same kind keep between their footprints. */
const KIND_MARGIN = 40;
/** How firmly that margin is enforced; it eases in from nothing at the margin's outer edge, so it works as a cushion and not a wall. */
const KIND_REPEL = 0.72;
/** How far apart, in pixels, the spots tried for a new root are along its direction from the middle. */
const FREE_SPOT_STEP = 12;
const LINK_PULL = 0.5;
const SPRING = 0.4;
const ORIENT_STEP_PX = 2.5;
/** How many times its own distance from its anchor a linked node must be before a member turns toward it. */
const ORIENT_STOP_RATIO = 1.3;
const COLLISION_STRENGTH = 0.85;
const FOREIGN_CENTER_RATIO = 1.1;
const FOREIGN_CENTER_MARGIN_PX = 6;
/** Passes of sibling separation run once after the last iteration. */
const FINAL_SIBLING_PASSES = 8;
const FRESH_ITERATIONS = 260;
const WARM_ITERATIONS = 90;
const FRESH_ALPHA = 1;
const WARM_ALPHA = 0.15;
/** Upper bound on pair checks across a solve, so the highest detail level stays responsive. */
const PAIR_CHECK_BUDGET = 90_000_000;
const MIN_ITERATIONS = 60;

/** A stable value in [0, 1) for a string. */
export function hash01(text: string, seed = 2166136261): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h / 4294967296;
}

function structureSignature(nodes: readonly ForceNodeSpec[], links: readonly ForceLinkSpec[]): string {
  const body = `${nodes.map((n) => `${n.id}|${Math.round(n.radius)}|${n.anchorId ?? ''}|${n.kind ?? ''}`).join(';')}#${links.map((l) => `${l.aId}>${l.bId}`).join(';')}`;
  return `${nodes.length}:${links.length}:${hash01(body).toString(36)}${hash01(body, 5381).toString(36)}`;
}

function isFinitePoint(point: ForcePoint | undefined): point is ForcePoint {
  return point !== undefined && Number.isFinite(point.x) && Number.isFinite(point.y);
}

function sq(value: number): number {
  return value * value;
}

export function solveForceLayout(
  specs: readonly ForceNodeSpec[],
  linkSpecs: readonly ForceLinkSpec[],
  previous?: ForceLayoutMemory | null,
  options: ForceLayoutOptions = {},
): ForceLayoutResult {
  // Gravity pulls clusters toward the middle and each other, and the clear space kept between clusters grows as it falls and shrinks as it rises, so a lower setting spreads the map and a higher one packs it. The space inside a cluster is not affected, and clusters never overlap, so how much closer a high setting can bring them depends on how much of the map is clear space and how much is clusters.
  const gravity = clampGravity(options.gravity);
  const gravityPull = GRAVITY * gravity;
  const spacing = spacingForGravity(gravity);
  const clusterGap = CLUSTER_GAP * spacing;
  const kindMargin = KIND_MARGIN * spacing;
  const seen = new Set<string>();
  const nodes = specs.filter((spec) => (seen.has(spec.id) ? false : (seen.add(spec.id), true)));
  const n = nodes.length;
  const signature = `${structureSignature(nodes, linkSpecs)}:g${gravity}`;
  if (n === 0) return { positions: new Map(), memory: { signature, positions: new Map() } };
  if (previous && previous.signature === signature && nodes.every((node) => isFinitePoint(previous.positions.get(node.id)))) {
    const same = new Map(nodes.map((node) => [node.id, { ...(previous.positions.get(node.id) as ForcePoint) }] as const));
    return { positions: same, memory: { signature, positions: same } };
  }

  const indexOf = new Map(nodes.map((node, i) => [node.id, i] as const));
  const radius = Float64Array.from(nodes.map((node) => Math.max(2, node.radius)));
  const anchor = new Int32Array(n).fill(-1);
  nodes.forEach((node, i) => {
    const a = node.anchorId === null ? undefined : indexOf.get(node.anchorId);
    if (a !== undefined && a !== i) anchor[i] = a;
  });
  // An anchor chain that loops back on itself is cut at the node that closes it.
  for (let i = 0; i < n; i += 1) {
    let cursor = anchor[i];
    for (let steps = 0; cursor !== -1 && steps <= n; steps += 1) {
      if (cursor === i) {
        anchor[i] = -1;
        break;
      }
      cursor = anchor[cursor];
    }
  }

  const children: number[][] = Array.from({ length: n }, () => []);
  const roots: number[] = [];
  for (let i = 0; i < n; i += 1) {
    if (anchor[i] === -1) roots.push(i);
    else children[anchor[i]].push(i);
  }
  // Anchors come before their members.
  const order: number[] = [...roots];
  const rootOf = new Int32Array(n).fill(-1);
  for (const r of roots) rootOf[r] = r;
  for (let k = 0; k < order.length; k += 1) {
    for (const child of children[order[k]]) {
      rootOf[child] = rootOf[order[k]];
      order.push(child);
    }
  }
  const subtree: number[][] = Array.from({ length: n }, () => []);
  for (let k = order.length - 1; k >= 0; k -= 1) {
    const i = order[k];
    for (const child of children[i]) subtree[i].push(child, ...subtree[child]);
  }

  // The disk each node and everything anchored beneath it needs, and how far each member sits from its anchor.
  const foot = new Float64Array(n);
  const rest = new Float64Array(n);
  for (let k = order.length - 1; k >= 0; k -= 1) {
    const i = order[k];
    const kids = children[i];
    if (kids.length === 0) {
      foot[i] = radius[i];
      continue;
    }
    let total = 0;
    let largest = 0;
    for (const kid of kids) {
      total += sq(foot[kid] + MEMBER_PAD);
      largest = Math.max(largest, foot[kid]);
    }
    foot[i] = radius[i] + INNER_GAP + PACK * Math.sqrt(total) + largest * 0.6;
    let cumulative = 0;
    for (const kid of kids) {
      const own = sq(foot[kid] + MEMBER_PAD);
      rest[kid] = Math.max(radius[i] + foot[kid] + ANCHOR_CLEARANCE, radius[i] + INNER_GAP + PACK * Math.sqrt(cumulative + own * 0.5));
      cumulative += own;
    }
  }

  // Links between nodes in different clusters; a link inside a cluster is already shown by the anchoring.
  const reach: number[][] = Array.from({ length: n }, () => []);
  const pairWeight = new Map<number, number>();
  for (const link of linkSpecs) {
    const a = indexOf.get(link.aId);
    const b = indexOf.get(link.bId);
    if (a === undefined || b === undefined || a === b || rootOf[a] === rootOf[b]) continue;
    reach[a].push(b);
    reach[b].push(a);
    const lo = Math.min(rootOf[a], rootOf[b]);
    const hi = Math.max(rootOf[a], rootOf[b]);
    pairWeight.set(lo * n + hi, (pairWeight.get(lo * n + hi) ?? 0) + 1);
  }
  const rootLinks = Array.from(pairWeight, ([key, weight]) => ({ a: Math.floor(key / n), b: key % n, weight }));

  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const hasPrevious = (i: number) => isFinitePoint(previous?.positions.get(nodes[i].id));
  const warm = roots.some(hasPrevious);

  // Starting positions: where a node was, otherwise a spiral for new roots and a golden-angle sunflower around the anchor for new members.
  const meanFootSq = roots.reduce((sum, r) => sum + sq(foot[r]), 0) / Math.max(1, roots.length);
  const spiralScale = (Math.sqrt(meanFootSq) + clusterGap) * 1.1;
  let spiralIndex = 0;
  const placedRoots: number[] = [];
  // The nearest spot to the middle, along a direction, where a new root's footprint clears every root already placed.
  const nearestFreeDistance = (root: number, angle: number) => {
    let extent = 0;
    for (const r of placedRoots) extent = Math.max(extent, Math.hypot(x[r], y[r]) + foot[r]);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    for (let distance = 0; distance <= extent; distance += FREE_SPOT_STEP) {
      const px = cos * distance;
      const py = sin * distance;
      if (placedRoots.every((r) => Math.hypot(x[r] - px, y[r] - py) >= foot[r] + foot[root] + clusterGap)) return distance;
    }
    return extent + foot[root] + clusterGap;
  };
  for (const r of roots) {
    const before = previous?.positions.get(nodes[r].id);
    if (isFinitePoint(before)) {
      x[r] = before.x;
      y[r] = before.y;
    } else if (warm) {
      const neighbors = reach[r].concat(subtree[r].flatMap((m) => reach[m])).map((m) => rootOf[m]).filter((root) => placedRoots.includes(root));
      const angle = hash01(nodes[r].id) * Math.PI * 2;
      if (neighbors.length > 0) {
        const cx = neighbors.reduce((sum, root) => sum + x[root], 0) / neighbors.length;
        const cy = neighbors.reduce((sum, root) => sum + y[root], 0) / neighbors.length;
        const gap = foot[r] + foot[neighbors[0]] + clusterGap;
        x[r] = cx + Math.cos(angle) * gap;
        y[r] = cy + Math.sin(angle) * gap;
      } else {
        const distance = nearestFreeDistance(r, angle);
        x[r] = Math.cos(angle) * distance;
        y[r] = Math.sin(angle) * distance;
      }
    } else {
      const spiralRadius = spiralScale * Math.sqrt(spiralIndex + 0.6);
      x[r] = Math.cos(spiralIndex * GOLDEN_ANGLE) * spiralRadius;
      y[r] = Math.sin(spiralIndex * GOLDEN_ANGLE) * spiralRadius;
      spiralIndex += 1;
    }
    placedRoots.push(r);
  }
  for (const i of order) {
    if (anchor[i] === -1) continue;
    const before = previous?.positions.get(nodes[i].id);
    if (isFinitePoint(before)) {
      x[i] = before.x;
      y[i] = before.y;
      continue;
    }
    const rank = children[anchor[i]].indexOf(i);
    const angle = hash01(nodes[anchor[i]].id) * Math.PI * 2 + rank * GOLDEN_ANGLE;
    x[i] = x[anchor[i]] + Math.cos(angle) * rest[i];
    y[i] = y[anchor[i]] + Math.sin(angle) * rest[i];
  }

  const shift = (i: number, dx: number, dy: number) => {
    x[i] += dx;
    y[i] += dy;
    for (const d of subtree[i]) {
      x[d] += dx;
      y[d] += dy;
    }
  };
  const mass = (i: number) => sq(foot[i]) + 1;

  // Roots that hold members pull in harder than lone items, so lone items settle outside the clusters instead of in the gaps between them.
  const holders = roots.filter((r) => children[r].length > 0).map((r) => foot[r]).sort((a, b) => a - b);
  const referenceFoot = holders.length > 0 ? holders[Math.floor(holders.length / 2)] : Math.sqrt(meanFootSq) + 1;
  const gravityWeight = (r: number) => Math.min(1, Math.max(LONE_GRAVITY_FLOOR, foot[r] / referenceFoot));

  // Pairs of roots of the same kind with no link between them keep a cushion of extra space, so same-kind things spread evenly instead of crowding or stacking.
  const cushionA: number[] = [];
  const cushionB: number[] = [];
  const cushionNeed: number[] = [];
  for (let i = 0; i < roots.length; i += 1) {
    const kind = nodes[roots[i]].kind;
    if (kind === undefined) continue;
    for (let j = i + 1; j < roots.length; j += 1) {
      const a = roots[i];
      const b = roots[j];
      if (nodes[b].kind !== kind || pairWeight.has(Math.min(a, b) * n + Math.max(a, b))) continue;
      cushionA.push(a);
      cushionB.push(b);
      cushionNeed.push(foot[a] + foot[b] + clusterGap + kindMargin);
    }
  }

  const siblingGroups = children.filter((kids) => kids.length > 1);
  const pairChecks = sq(roots.length) * 2 + cushionA.length + siblingGroups.reduce((sum, kids) => sum + sq(kids.length), 0) + 1;
  const baseIterations = warm ? WARM_ITERATIONS : FRESH_ITERATIONS;
  const iterations = Math.max(MIN_ITERATIONS, Math.min(baseIterations, Math.floor(PAIR_CHECK_BUDGET / pairChecks)));
  const alphaStart = warm ? WARM_ALPHA : FRESH_ALPHA;

  const separate = (a: number, b: number, need: number, move: (i: number, dx: number, dy: number) => void, share: number) => {
    let dx = x[b] - x[a];
    let dy = y[b] - y[a];
    let d = Math.hypot(dx, dy);
    if (d >= need) return;
    if (d < 1e-6) {
      const angle = hash01(`${nodes[a].id}|${nodes[b].id}`) * Math.PI * 2;
      dx = Math.cos(angle);
      dy = Math.sin(angle);
      d = 1;
    }
    const push = (need - d) * COLLISION_STRENGTH;
    const ux = dx / d;
    const uy = dy / d;
    move(a, -ux * push * (1 - share), -uy * push * (1 - share));
    move(b, ux * push * share, uy * push * share);
  };

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const alpha = alphaStart * Math.pow(1 - iteration / iterations, 1.5) + 0.003;

    for (const r of roots) {
      const pull = gravityPull * alpha * gravityWeight(r);
      shift(r, -x[r] * pull, -y[r] * pull);
    }
    for (const link of rootLinks) {
      const dx = x[link.b] - x[link.a];
      const dy = y[link.b] - y[link.a];
      const d = Math.hypot(dx, dy);
      const wanted = foot[link.a] + foot[link.b] + clusterGap;
      if (d <= wanted || d < 1e-6) continue;
      const pull = (d - wanted) * LINK_PULL * alpha * Math.min(1, 0.25 + 0.25 * link.weight);
      const shareB = mass(link.a) / (mass(link.a) + mass(link.b));
      shift(link.a, (dx / d) * pull * (1 - shareB), (dy / d) * pull * (1 - shareB));
      shift(link.b, -(dx / d) * pull * shareB, -(dy / d) * pull * shareB);
    }
    for (let k = 0; k < cushionA.length; k += 1) {
      const a = cushionA[k];
      const b = cushionB[k];
      const dx = x[b] - x[a];
      const dy = y[b] - y[a];
      const d = Math.hypot(dx, dy);
      if (d >= cushionNeed[k]) continue;
      const angle = d < 1e-6 ? hash01(`${nodes[a].id}|${nodes[b].id}`) * Math.PI * 2 : 0;
      const ux = d < 1e-6 ? Math.cos(angle) : dx / d;
      const uy = d < 1e-6 ? Math.sin(angle) : dy / d;
      const push = (cushionNeed[k] - d) * KIND_REPEL * alpha;
      const shareB = mass(a) / (mass(a) + mass(b));
      shift(a, -ux * push * (1 - shareB), -uy * push * (1 - shareB));
      shift(b, ux * push * shareB, uy * push * shareB);
    }
    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 0; i < roots.length; i += 1) {
        for (let j = i + 1; j < roots.length; j += 1) {
          const a = roots[i];
          const b = roots[j];
          separate(a, b, foot[a] + foot[b] + clusterGap, shift, mass(a) / (mass(a) + mass(b)));
        }
      }
    }

    // Inside clusters: face the other clusters a member links to, then hold the distance from the anchor.
    for (const i of order) {
      const a = anchor[i];
      if (a === -1) continue;
      if (reach[i].length > 0) {
        let sx = 0;
        let sy = 0;
        for (const other of reach[i]) {
          const dx = x[other] - x[i];
          const dy = y[other] - y[i];
          const d = Math.hypot(dx, dy);
          // A member stops turning once the thing it links to is as near as its own anchor, so it never reads as belonging to that instead.
          if (d < rest[i] * ORIENT_STOP_RATIO) continue;
          sx += dx / d;
          sy += dy / d;
        }
        const length = Math.hypot(sx, sy);
        if (length > 1e-6) shift(i, (sx / length) * ORIENT_STEP_PX * alpha, (sy / length) * ORIENT_STEP_PX * alpha);
      }
      let dx = x[i] - x[a];
      let dy = y[i] - y[a];
      let d = Math.hypot(dx, dy);
      if (d < 1e-6) {
        const angle = hash01(nodes[i].id) * Math.PI * 2;
        dx = Math.cos(angle);
        dy = Math.sin(angle);
        d = 1;
      }
      const correction = (rest[i] - d) * SPRING;
      shift(i, (dx / d) * correction, (dy / d) * correction);
    }
    // Keep every member nearer to its own anchor than to the center of any other cluster, so it never reads as belonging to a neighbor.
    for (const i of order) {
      const a = anchor[i];
      if (a === -1) continue;
      const own = Math.hypot(x[i] - x[a], y[i] - y[a]);
      const need = own * FOREIGN_CENTER_RATIO + FOREIGN_CENTER_MARGIN_PX;
      for (const r of roots) {
        if (r === rootOf[i]) continue;
        const dx = x[i] - x[r];
        const dy = y[i] - y[r];
        const d = Math.hypot(dx, dy);
        if (d >= need) continue;
        const push = (need - d) * 0.5;
        const ux = d < 1e-6 ? 1 : dx / d;
        const uy = d < 1e-6 ? 0 : dy / d;
        shift(i, ux * push, uy * push);
      }
    }
    for (let pass = 0; pass < 2; pass += 1) {
      for (const kids of siblingGroups) {
        for (let i = 0; i < kids.length; i += 1) {
          for (let j = i + 1; j < kids.length; j += 1) {
            separate(kids[i], kids[j], foot[kids[i]] + foot[kids[j]] + SIBLING_GAP, shift, 0.5);
          }
        }
      }
    }
  }

  // The soft forces above can leave siblings overlapping by a pixel or two at the end; a few passes of the hard separation alone settle that.
  for (let pass = 0; pass < FINAL_SIBLING_PASSES; pass += 1) {
    for (const kids of siblingGroups) {
      for (let i = 0; i < kids.length; i += 1) {
        for (let j = i + 1; j < kids.length; j += 1) {
          separate(kids[i], kids[j], foot[kids[i]] + foot[kids[j]] + SIBLING_GAP, shift, 0.5);
        }
      }
    }
  }

  const positions = new Map<string, ForcePoint>();
  nodes.forEach((node, i) => positions.set(node.id, { x: x[i], y: y[i] }));
  return { positions, memory: { signature, positions } };
}

/** The most positions a layout memory keeps, so a long session cannot grow it without bound. */
const MEMORY_LIMIT = 5000;

/** The latest solve laid over what was remembered before, so an item that is hidden for a while (show less, then show more) returns to where it was. */
export function mergeLayoutMemory(older: ForceLayoutMemory | null, latest: ForceLayoutMemory): ForceLayoutMemory {
  if (!older || older.positions.size + latest.positions.size > MEMORY_LIMIT) return latest;
  const positions = new Map(older.positions);
  for (const [id, point] of latest.positions) positions.set(id, point);
  return { signature: latest.signature, positions };
}
