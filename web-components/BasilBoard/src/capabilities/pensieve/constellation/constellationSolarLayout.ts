import { circularMean, LAYOUT_REFINEMENT_PASSES, spreadAngles } from './constellationAngularLayout';
import { detailCapsForLevel } from './constellationDetailLevels';
import { assignOrbitRing, ORBITAL_RINGS, styledNodeRadius } from './constellationNodeModel';
import { compareChosenSort, compareNewestFirst } from './constellationRanking';
import type {
  ConstellationEdge,
  ConstellationLayoutInput,
  ConstellationNode,
} from './constellationTypes';

/** The caps at the lowest detail level; expanding the focal node lifts them, and higher detail levels raise them (see constellationDetailLevels). */
export const SOLAR_DIRECT_NEIGHBOR_CAP = detailCapsForLevel(0).solarDirect;
const SOLAR_SECOND_HOP_EXPANDED_CAP = 60;
const ORBIT_MIN_ARC_PX = 36;

/** Mean direction of a node's placed links, damped toward its current angle so repeated passes settle instead of oscillating. */
function desiredAngleFromLinks(
  nodeId: string,
  links: ReadonlyMap<string, readonly string[]>,
  angleById: ReadonlyMap<string, number>,
): number {
  const current = angleById.get(nodeId) ?? 0;
  const linked = (links.get(nodeId) ?? [])
    .map((id) => angleById.get(id))
    .filter((angle): angle is number => angle !== undefined);
  if (linked.length === 0) return current;
  return circularMean([current, ...linked], [0.5, ...linked.map(() => 1)]) ?? current;
}

type Vec3 = [number, number, number];

/** 2D layout pixels to 3D world units, shared with the cluster layout. */
const WORLD_SCALE = 0.045;
/** Shell positions stay within this latitude of the equator, so the system keeps a readable face-on view while gaining depth when rotated. */
export const SHELL_MAX_LATITUDE = (40 * Math.PI) / 180;
const SHELL_REFINEMENT_PASSES = 32;
/** How strongly an item turns toward the items it links to on each pass, against keeping its own direction. */
const SHELL_LINK_PULL = 0.35;
/** Moons orbit their parent on a small shell that grows with the number of moons, in world units. */
const MOON_BASE_RADIUS = 1.7;
const MOON_RADIUS_STEP = 0.12;
/** Moons spread over a cap facing away from the focal item, so they sit outside their parent rather than between it and the center. */
const MOON_CAP_HALF_ANGLE = (70 * Math.PI) / 180;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (a: Vec3): Vec3 => {
  const len = length(a);
  return len > 1e-9 ? scale(a, 1 / len) : [1, 0, 0];
};

/** Unit direction for an azimuth around the vertical axis and a latitude above the equator; y is up, matching the 3D canvas. */
function directionFrom(azimuth: number, latitude: number): Vec3 {
  return [Math.cos(latitude) * Math.cos(azimuth), Math.sin(latitude), Math.cos(latitude) * Math.sin(azimuth)];
}

/** Keeps a direction inside the latitude band without changing its azimuth. */
function clampToBand(direction: Vec3): Vec3 {
  const unit = normalize(direction);
  const latitude = Math.asin(Math.max(-1, Math.min(1, unit[1])));
  if (Math.abs(latitude) <= SHELL_MAX_LATITUDE) return unit;
  return directionFrom(Math.atan2(unit[2], unit[0]), Math.sign(latitude) * SHELL_MAX_LATITUDE);
}

interface ShellPlacement {
  node: ConstellationNode;
  radiusPx: number;
}

/**
 * Places items on spherical shells around the focal item. Each starts at its refined 2D angle with a spread latitude, then repeatedly turns toward the items it links to and pushes away from neighbors on its own shell that sit closer than the minimum arc.
 * Returns each item's position in world units.
 */
function placeOnShells(
  placements: readonly ShellPlacement[],
  angleById: ReadonlyMap<string, number>,
  links: ReadonlyMap<string, readonly string[]>,
): Map<string, Vec3> {
  const directions = new Map<string, Vec3>();
  placements.forEach(({ node }, idx) => {
    const seed = ((idx * 0.6180339887) % 1) * 2 - 1;
    directions.set(node.id, directionFrom(angleById.get(node.id) ?? 0, seed * SHELL_MAX_LATITUDE * 0.85));
  });

  for (let pass = 0; pass < SHELL_REFINEMENT_PASSES; pass += 1) {
    const next = new Map<string, Vec3>();
    for (const { node } of placements) {
      const own = directions.get(node.id)!;
      const linked = (links.get(node.id) ?? []).map((id) => directions.get(id)).filter((dir): dir is Vec3 => dir !== undefined);
      if (linked.length === 0) {
        next.set(node.id, own);
        continue;
      }
      const mean = scale(linked.reduce(add, [0, 0, 0] as Vec3), 1 / linked.length);
      next.set(node.id, normalize(add(own, scale(mean, SHELL_LINK_PULL))));
    }
    for (let i = 0; i < placements.length; i += 1) {
      const a = placements[i];
      for (let j = i + 1; j < placements.length; j += 1) {
        const b = placements[j];
        if (a.radiusPx !== b.radiusPx) continue;
        const minSeparation = ORBIT_MIN_ARC_PX / a.radiusPx;
        const dirA = next.get(a.node.id)!;
        const dirB = next.get(b.node.id)!;
        let apart = sub(dirA, dirB);
        let distance = length(apart);
        if (distance >= minSeparation) continue;
        if (distance < 1e-6) {
          // Coincident items separate along a fixed tangent so the result stays deterministic.
          apart = cross(dirA, [0, 1, 0]);
          distance = length(apart) || 1;
        }
        const push = scale(apart, ((minSeparation - distance) * 0.5) / distance);
        next.set(a.node.id, normalize(add(dirA, push)));
        next.set(b.node.id, normalize(sub(dirB, push)));
      }
    }
    for (const [id, dir] of next) directions.set(id, clampToBand(dir));
  }

  const positions = new Map<string, Vec3>();
  for (const { node, radiusPx } of placements) positions.set(node.id, scale(directions.get(node.id)!, radiusPx * WORLD_SCALE));
  return positions;
}

/** Spreads moons over a cap around the outward direction from the focal item: one moon sits straight out, more fan out in a golden-angle spiral. */
function moonPositions(parent: Vec3, count: number): Vec3[] {
  const outward = normalize(parent);
  const helper: Vec3 = Math.abs(outward[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const tangentA = normalize(cross(outward, helper));
  const tangentB = cross(outward, tangentA);
  const radius = MOON_BASE_RADIUS + MOON_RADIUS_STEP * count;
  return Array.from({ length: count }, (_, idx) => {
    const t = count === 1 ? 0 : idx / (count - 1);
    const polar = MOON_CAP_HALF_ANGLE * Math.sqrt(t);
    const azimuth = idx * GOLDEN_ANGLE;
    const sideways = add(scale(tangentA, Math.cos(azimuth)), scale(tangentB, Math.sin(azimuth)));
    const direction = add(scale(outward, Math.cos(polar)), scale(sideways, Math.sin(polar)));
    return add(parent, scale(direction, radius));
  });
}

/** How many items a solar system could draw with no caps: the focal item, its direct neighbors, and the items that link to those neighbors. The map's "drawn of candidates" count is measured against this. */
export function countSolarCandidates(allNodes: readonly ConstellationNode[], allEdges: readonly ConstellationEdge[], focalId: string): number {
  const direct = new Set<string>();
  for (const edge of allEdges) {
    if (edge.fromId === focalId && edge.toId !== focalId) direct.add(edge.toId);
    else if (edge.toId === focalId && edge.fromId !== focalId) direct.add(edge.fromId);
  }
  const known = new Set(allNodes.map((node) => node.id));
  const secondHop = new Set<string>();
  for (const edge of allEdges) {
    if (direct.has(edge.fromId) && edge.toId !== focalId && !direct.has(edge.toId) && known.has(edge.toId)) secondHop.add(edge.toId);
    else if (direct.has(edge.toId) && edge.fromId !== focalId && !direct.has(edge.fromId) && known.has(edge.fromId)) secondHop.add(edge.fromId);
  }
  return 1 + [...direct].filter((id) => known.has(id)).length + secondHop.size;
}

/**
 * Focus Solar System shows ONLY the focal hub's actual neighborhood: direct 1-hop neighbors in Rings 1-2, plus 2-hop related nodes (connected to a visible 1-hop neighbor) in Ring 3 — never unrelated disconnected items.
 * Positions nodes in place and returns the visible nodes, focal first.
 */
export function layoutSolarSystem(input: ConstellationLayoutInput, focalId: string): ConstellationNode[] {
  const { allNodes, allEdges, nodeMap, hubEntityTypes, expandedNodeIds } = input;
  const focalNode = nodeMap.get(focalId)!;
  focalNode.isFocal = true;
  focalNode.ring = 0;
  focalNode.radius = styledNodeRadius(focalNode, true, hubEntityTypes.has(focalNode.entityType));
  focalNode.x = 0;
  focalNode.y = 0;
  focalNode.x3d = 0;
  focalNode.y3d = 0;
  focalNode.z3d = 0;
  const focalExpanded = expandedNodeIds.has(focalId);
  const caps = input.caps ?? detailCapsForLevel(0);

  // Prioritize direct neighbors of focal node, then remaining top nodes so the canvas stays readable.
  const neighborEdges = new Map<string, ConstellationEdge[]>();
  for (const edge of allEdges) {
    if (edge.fromId === focalId) {
      neighborEdges.set(edge.toId, [...(neighborEdges.get(edge.toId) ?? []), edge]);
    } else if (edge.toId === focalId) {
      neighborEdges.set(edge.fromId, [...(neighborEdges.get(edge.fromId) ?? []), edge]);
    }
  }

  const rankSolarOrbiter = (a: ConstellationNode, b: ConstellationNode): number => {
    // With a sort chosen, the sort alone decides which neighbors are drawn.
    const chosen = compareChosenSort(a, b);
    if (chosen !== null && chosen !== 0) return chosen;
    const aWait = a.waitingOnUser ? 1 : 0;
    const bWait = b.waitingOnUser ? 1 : 0;
    if (aWait !== bWait) return bWait - aWait;
    const newest = compareNewestFirst(a, b);
    if (newest !== 0) return newest;
    const aStyled = a.renderStyle?.matchedRuleLabels.length ? 1 : 0;
    const bStyled = b.renderStyle?.matchedRuleLabels.length ? 1 : 0;
    if (aStyled !== bStyled) return bStyled - aStyled;
    const aHub = (hubEntityTypes.has(a.entityType) || a.entityType === 'agent_task') ? 1 : 0;
    const bHub = (hubEntityTypes.has(b.entityType) || b.entityType === 'agent_task') ? 1 : 0;
    if (aHub !== bHub) return bHub - aHub;
    return b.degree - a.degree;
  };

  const directNeighbors = allNodes
    .filter((n) => n.id !== focalId && neighborEdges.has(n.id))
    .sort(rankSolarOrbiter)
    .slice(0, focalExpanded ? undefined : caps.solarDirect);
  const directNeighborIds = new Set(directNeighbors.map((n) => n.id));
  const secondHopIds = new Set<string>();
  for (const edge of allEdges) {
    if (directNeighborIds.has(edge.fromId) && edge.toId !== focalId && !directNeighborIds.has(edge.toId)) {
      secondHopIds.add(edge.toId);
    } else if (directNeighborIds.has(edge.toId) && edge.fromId !== focalId && !directNeighborIds.has(edge.fromId)) {
      secondHopIds.add(edge.fromId);
    }
  }
  const secondHopNeighbors = allNodes
    .filter((n) => secondHopIds.has(n.id))
    .sort(rankSolarOrbiter)
    .slice(0, focalExpanded ? Math.max(SOLAR_SECOND_HOP_EXPANDED_CAP, caps.solarSecondHop) : caps.solarSecondHop);
  const visibleOrbiters = [...directNeighbors, ...secondHopNeighbors];

  const buckets: Record<1 | 2 | 3, ConstellationNode[]> = { 1: [], 2: [], 3: [] };
  for (const node of visibleOrbiters) {
    const relEdges = neighborEdges.get(node.id) ?? [];
    const hasUrgentEdge = relEdges.some((e) => e.edgeType === 'blocks' || e.edgeType === 'depends_on');
    const hasSuggestedOnly = relEdges.length > 0 && relEdges.every((e) => e.state === 'suggested');
    const computedRing = neighborEdges.has(node.id)
      ? assignOrbitRing(node, hasUrgentEdge, hasSuggestedOnly)
      : 3;
    const ring = node.renderStyle?.ringOverride ?? computedRing;
    node.ring = ring;
    node.radius = styledNodeRadius(node, false, hubEntityTypes.has(node.entityType));
    buckets[ring].push(node);
  }

  // Each orbiter moves toward the angles of the orbiters it links to, so connectors stay short and cross as little as possible.
  const orbiterIds = new Set(visibleOrbiters.map((n) => n.id));
  const orbiterLinks = new Map<string, string[]>();
  for (const edge of allEdges) {
    if (!orbiterIds.has(edge.fromId) || !orbiterIds.has(edge.toId)) continue;
    if (!orbiterLinks.has(edge.fromId)) orbiterLinks.set(edge.fromId, []);
    if (!orbiterLinks.has(edge.toId)) orbiterLinks.set(edge.toId, []);
    orbiterLinks.get(edge.fromId)!.push(edge.toId);
    orbiterLinks.get(edge.toId)!.push(edge.fromId);
  }
  const angleById = new Map<string, number>();
  for (const ringSpec of ORBITAL_RINGS) {
    const list = buckets[ringSpec.ring];
    const angleOffset = ringSpec.ring === 1 ? -Math.PI / 2 : ringSpec.ring === 2 ? -Math.PI / 3 : -Math.PI / 5;
    list.forEach((node, idx) => angleById.set(node.id, angleOffset + (idx / list.length) * Math.PI * 2));
  }
  for (let pass = 0; pass < LAYOUT_REFINEMENT_PASSES; pass += 1) {
    for (const ringSpec of ORBITAL_RINGS) {
      const list = buckets[ringSpec.ring];
      if (list.length === 0) continue;
      const desired = list.map((node) => desiredAngleFromLinks(node.id, orbiterLinks, angleById));
      const placed = spreadAngles(desired, ORBIT_MIN_ARC_PX / ringSpec.radius);
      list.forEach((node, idx) => angleById.set(node.id, placed[idx]));
    }
  }

  for (const ringSpec of ORBITAL_RINGS) {
    const list = [...buckets[ringSpec.ring]].sort((a, b) => (angleById.get(a.id) ?? 0) - (angleById.get(b.id) ?? 0));
    const count = list.length;
    if (count === 0) continue;
    list.forEach((node, idx) => {
      const angle = angleById.get(node.id) ?? 0;
      const radialStagger = count > 14 ? (idx % 2 === 0 ? -16 : 16) : 0;
      const effectiveRadius = ringSpec.radius + radialStagger;
      node.x = Math.cos(angle) * effectiveRadius;
      node.y = Math.sin(angle) * effectiveRadius;
    });
  }

  // In 3D, a second-hop item orbits the direct neighbor it connects through, unless a render rule pins it to a ring.
  const moonParentById = new Map<string, string>();
  for (const node of secondHopNeighbors) {
    if (node.renderStyle?.ringOverride) continue;
    const parent = directNeighbors.find((candidate) => orbiterLinks.get(candidate.id)?.includes(node.id));
    if (parent) moonParentById.set(node.id, parent.id);
  }
  const radiusPxForRing = new Map<number, number>(ORBITAL_RINGS.map((ringSpec) => [ringSpec.ring, ringSpec.radius]));
  const shellPlacements: ShellPlacement[] = visibleOrbiters
    .filter((node) => !moonParentById.has(node.id))
    .map((node) => ({ node, radiusPx: radiusPxForRing.get(node.ring) ?? ORBITAL_RINGS[ORBITAL_RINGS.length - 1].radius }));
  const positions = placeOnShells(shellPlacements, angleById, orbiterLinks);

  const moonsByParent = new Map<string, ConstellationNode[]>();
  for (const node of secondHopNeighbors) {
    const parentId = moonParentById.get(node.id);
    if (!parentId) continue;
    moonsByParent.set(parentId, [...(moonsByParent.get(parentId) ?? []), node]);
  }
  for (const [parentId, moons] of moonsByParent) {
    const parentPosition = positions.get(parentId);
    if (!parentPosition) continue;
    const ordered = [...moons].sort((a, b) => (angleById.get(a.id) ?? 0) - (angleById.get(b.id) ?? 0));
    moonPositions(parentPosition, ordered.length).forEach((position, idx) => positions.set(ordered[idx].id, position));
  }

  for (const node of visibleOrbiters) {
    const [x3d, y3d, z3d] = positions.get(node.id) ?? [0, 0, 0];
    node.x3d = x3d;
    node.y3d = y3d;
    node.z3d = z3d;
  }

  return [focalNode, ...visibleOrbiters];
}
