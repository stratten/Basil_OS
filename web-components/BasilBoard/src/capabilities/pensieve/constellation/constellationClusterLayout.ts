import { detailCapsForLevel, type ConstellationDetailCaps } from './constellationDetailLevels';
import { hash01, solveForceLayout, type ForceLayoutMemory, type ForceLinkSpec, type ForceNodeSpec } from './constellationForceLayout';
import { styledNodeRadius } from './constellationNodeModel';
import { compareHubRelevance, compareMemberRelevance } from './constellationRanking';
import type { ConstellationLayoutInput, ConstellationNode } from './constellationTypes';

/** The caps at the lowest detail level; a hub in `expandedNodeIds` lifts its own child cap. Higher detail levels raise every cap together (see constellationDetailLevels). */
export const CLUSTER_KIDS_PER_HUB_CAP = detailCapsForLevel(0).kidsPerHub;
/** Layout pixels to scene units, as in the other layouts. */
const SCENE_UNITS_PER_PX = 0.045;
/** The height of the plane lone items drift on in the 3D view. */
const LONE_ITEM_Y3D = -2.2;

function capsOf(input: ConstellationLayoutInput): ConstellationDetailCaps {
  return input.caps ?? detailCapsForLevel(0);
}

/** The edge type that says an item is part of another: a checklist item belongs to its task. */
const OWNERSHIP_EDGE_TYPE = 'belongs_to';

/** The tasks that own at least one item that is not finished, from the links that say an item belongs to a task. */
function tasksOwningOpenWork(input: ConstellationLayoutInput): Set<string> {
  const owners = new Set<string>();
  for (const edge of input.allEdges) {
    if (edge.edgeType !== OWNERSHIP_EDGE_TYPE) continue;
    const member = input.nodeMap.get(edge.fromId);
    const owner = input.nodeMap.get(edge.toId);
    if (!member || owner?.entityType !== 'agent_task') continue;
    if (member.isOpen ?? !member.isFinished) owners.add(owner.id);
  }
  return owners;
}

/** Prefer conceptual hubs and top-level agent tasks as cluster centers so multiple open tasks render simultaneously, with a task that owns open items ahead of a topic that only mentions them. Expanded nodes always become hubs. */
function selectMacroHubs(input: ConstellationLayoutInput): ConstellationNode[] {
  const { allNodes, nodeMap, localDegree, hubEntityTypes, expandedNodeIds } = input;
  const owners = tasksOwningOpenWork(input);
  // An item that belongs to something in the map is drawn around it, so it is never a center of its own, however few centers there are to fill.
  const ownedIds = new Set(input.allEdges.filter((edge) => edge.edgeType === OWNERSHIP_EDGE_TYPE && nodeMap.has(edge.toId)).map((edge) => edge.fromId));
  const rankedClusterHubs = [...allNodes]
    .filter((n) => hubEntityTypes.has(n.entityType) || n.entityType === 'agent_task' || ((localDegree.get(n.id) ?? 0) > 0 && !ownedIds.has(n.id)))
    .sort((a, b) => compareHubRelevance(a, b, {
      isTopLevel: (node) => hubEntityTypes.has(node.entityType) || node.entityType === 'agent_task',
      localDegree,
      ownsOpenWork: (node) => owners.has(node.id),
    }));
  const macroHubs = (rankedClusterHubs.length > 0 ? rankedClusterHubs : allNodes).slice(0, capsOf(input).macroHubs);
  for (const expandedId of expandedNodeIds) {
    const expandedNode = nodeMap.get(expandedId);
    if (expandedNode && !macroHubs.includes(expandedNode)) macroHubs.push(expandedNode);
  }
  return macroHubs;
}

/** Where each non-hub item is drawn: around the cluster center it belongs to. An item that belongs to a task is always drawn around that task, however many other centers it also links to. When the task is not itself a center, the item goes to the center its task is drawn around, so it stays beside its task. Only an item with no owner in the map is placed by relevance, with an expanded center preferred, and the other centers it links to are reached by a connector. `owned` holds the items placed by what they belong to. */
function assignParentHubs(macroHubs: ConstellationNode[], input: ConstellationLayoutInput): { parentHubId: Map<string, string>; owned: Set<string> } {
  const { allNodes, allEdges, expandedNodeIds } = input;
  const macroHubIds = new Set(macroHubs.map((h) => h.id));
  const hubRankById = new Map(macroHubs.map((h, index) => [h.id, index] as const));
  const hubRankOf = (hubId: string) => hubRankById.get(hubId) ?? Infinity;
  const parentHubId = new Map<string, string>();
  const owned = new Set<string>();
  const ownerIdsOf = new Map<string, string[]>();
  for (const edge of allEdges) {
    if (edge.edgeType !== OWNERSHIP_EDGE_TYPE) continue;
    ownerIdsOf.set(edge.fromId, [...(ownerIdsOf.get(edge.fromId) ?? []), edge.toId]);
  }

  for (const node of allNodes) {
    if (macroHubIds.has(node.id)) continue;
    const ownerHubs = (ownerIdsOf.get(node.id) ?? []).filter((id) => macroHubIds.has(id)).sort((a, b) => hubRankOf(a) - hubRankOf(b));
    if (ownerHubs.length > 0) {
      parentHubId.set(node.id, ownerHubs[0]);
      owned.add(node.id);
      continue;
    }
    const hubIds = allEdges
      .filter((e) => (e.fromId === node.id && macroHubIds.has(e.toId)) || (e.toId === node.id && macroHubIds.has(e.fromId)))
      .map((e) => (macroHubIds.has(e.fromId) ? e.fromId : e.toId));
    if (hubIds.length === 0) continue;
    // An item that links to several centers belongs to the most relevant one, which is the earliest in the ranking.
    const mostRelevant = hubIds.reduce((best, id) => (hubRankOf(id) < hubRankOf(best) ? id : best), hubIds[0]);
    parentHubId.set(node.id, hubIds.find((id) => expandedNodeIds.has(id)) ?? mostRelevant);
  }

  // An item whose task is not a center follows its task into the cluster the task was placed in.
  const placedByRelevance = new Map(parentHubId);
  for (const node of allNodes) {
    if (macroHubIds.has(node.id) || owned.has(node.id)) continue;
    for (const ownerId of ownerIdsOf.get(node.id) ?? []) {
      const ownerParent = placedByRelevance.get(ownerId);
      if (!ownerParent) continue;
      parentHubId.set(node.id, ownerParent);
      owned.add(node.id);
      break;
    }
  }
  return { parentHubId, owned };
}

/** Assigns every non-hub node to a parent hub and selects which children and unattached nodes stay visible. */
function selectClusterMembers(macroHubs: ConstellationNode[], input: ConstellationLayoutInput) {
  const { allNodes, expandedNodeIds } = input;
  const macroHubIds = new Set(macroHubs.map((h) => h.id));
  const { parentHubId } = assignParentHubs(macroHubs, input);
  const childrenByHub = new Map<string, ConstellationNode[]>();
  const unclustered: ConstellationNode[] = [];
  for (const node of allNodes) {
    if (macroHubIds.has(node.id)) continue;
    const parentId = parentHubId.get(node.id);
    if (parentId) {
      childrenByHub.set(parentId, [...(childrenByHub.get(parentId) ?? []), node]);
    } else {
      unclustered.push(node);
    }
  }

  const selectedKidsByHub = new Map<string, ConstellationNode[]>();
  for (const hub of macroHubs) {
    const kids = [...(childrenByHub.get(hub.id) ?? [])]
      .sort(compareMemberRelevance)
      .slice(0, expandedNodeIds.has(hub.id) ? undefined : capsOf(input).kidsPerHub);
    selectedKidsByHub.set(hub.id, kids);
    for (const kid of kids) {
      kid.ring = kid.renderStyle?.ringOverride ?? (kid.waitingOnUser ? 1 : 2);
      kid.radius = styledNodeRadius(kid, false, false);
    }
  }

  const visibleUnclustered = [...unclustered]
    .sort(compareMemberRelevance)
    .slice(0, capsOf(input).unclustered);
  for (const node of visibleUnclustered) {
    node.ring = node.renderStyle?.ringOverride ?? 3;
    node.radius = styledNodeRadius(node, false, false);
  }
  return { selectedKidsByHub, visibleUnclustered, parentHubId };
}

export interface ClusterLayoutResult {
  nodes: ConstellationNode[];
  /** What the next layout should start from, so the map moves only as much as the data changed. */
  memory: ForceLayoutMemory;
}

/** For each visible item that belongs to another visible item, the owner it is drawn around. An item with several visible owners follows the one that comes first in `visible`. */
function visibleOwners(input: ConstellationLayoutInput, visible: readonly ConstellationNode[]): Map<string, string> {
  const rank = new Map(visible.map((node, index) => [node.id, index] as const));
  const ownerOf = new Map<string, string>();
  for (const edge of input.allEdges) {
    if (edge.edgeType !== OWNERSHIP_EDGE_TYPE || edge.fromId === edge.toId) continue;
    const memberRank = rank.get(edge.fromId);
    const ownerRank = rank.get(edge.toId);
    if (memberRank === undefined || ownerRank === undefined) continue;
    const current = ownerOf.get(edge.fromId);
    if (current === undefined || ownerRank < (rank.get(current) ?? Infinity)) ownerOf.set(edge.fromId, edge.toId);
  }
  return ownerOf;
}

/** Global multi-hub cluster layout. Positions nodes in place and returns the visible nodes: hubs, then their children, then unattached items. Every item is drawn around what it belongs to, wherever that sits, and clusters are placed by a force layout with no outer boundary. */
export function layoutClusters(input: ConstellationLayoutInput): ClusterLayoutResult {
  const macroHubs = selectMacroHubs(input);
  const { selectedKidsByHub, visibleUnclustered, parentHubId } = selectClusterMembers(macroHubs, input);
  const kids = macroHubs.flatMap((hub) => selectedKidsByHub.get(hub.id) ?? []);
  const visible = [...macroHubs, ...kids, ...visibleUnclustered];
  const visibleIds = new Set(visible.map((node) => node.id));
  const ownerOf = visibleOwners(input, visible);

  macroHubs.forEach((hub) => {
    // No hub is focal here: a focal item's label is pinned full size above every other label and its orb gets the processing accent, which would single out whichever hub ranks first on every open.
    hub.isFocal = false;
    hub.ring = 0;
    hub.radius = styledNodeRadius(hub, false, true);
  });

  const hubIds = new Set(macroHubs.map((hub) => hub.id));
  const anchorOf = (node: ConstellationNode): string | null => {
    if (hubIds.has(node.id)) return null;
    return ownerOf.get(node.id) ?? parentHubId.get(node.id) ?? null;
  };
  const specs: ForceNodeSpec[] = visible.map((node) => ({ id: node.id, radius: node.radius, anchorId: anchorOf(node), kind: node.entityType }));
  const links: ForceLinkSpec[] = input.allEdges
    .filter((edge) => visibleIds.has(edge.fromId) && visibleIds.has(edge.toId) && edge.fromId !== edge.toId)
    .map((edge) => ({ aId: edge.fromId, bId: edge.toId }));
  const { positions, memory } = solveForceLayout(specs, links, input.previousLayout, { gravity: input.gravity });

  const anchorById = new Map(specs.map((spec) => [spec.id, spec.anchorId] as const));
  const nodeById = new Map(visible.map((node) => [node.id, node] as const));
  const heightCache = new Map<string, number>();
  // Height in the 3D view follows the anchor, with a small swing by direction, so a cluster reads as one cloud. The values depend only on ids and positions, so they stay put when other items come and go.
  const heightOf = (node: ConstellationNode, depth = 0): number => {
    const cached = heightCache.get(node.id);
    if (cached !== undefined) return cached;
    const anchorId = anchorById.get(node.id) ?? null;
    const anchorNode = anchorId === null || depth > 8 ? undefined : nodeById.get(anchorId);
    let height: number;
    if (!anchorNode) {
      height = hubIds.has(node.id) ? (Math.floor(hash01(node.id) * 3) - 1) * 2.4 : LONE_ITEM_Y3D;
    } else {
      const angle = Math.atan2(node.y - anchorNode.y, node.x - anchorNode.x);
      height = heightOf(anchorNode, depth + 1) + Math.sin(angle * 2) * 1.4;
    }
    heightCache.set(node.id, height);
    return height;
  };
  for (const node of visible) {
    const point = positions.get(node.id) ?? { x: 0, y: 0 };
    node.x = point.x;
    node.y = point.y;
    node.x3d = node.x * SCENE_UNITS_PER_PX;
    node.z3d = node.y * SCENE_UNITS_PER_PX;
  }
  for (const node of visible) node.y3d = heightOf(node);

  return { nodes: visible, memory };
}
