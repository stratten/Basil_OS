import type { GraphViewNode, GraphViewNodeLink } from '../pensieveApi';
import { followUpDueMs } from '../constellation/constellationFollowUp';
import { computeNodeForm, computeNodeTone, isFinishedWorkState } from '../constellation/constellationNodeModel';
import { parseActivityMs } from '../constellation/constellationRanking';
import type { ConstellationEdge, ConstellationNode } from '../constellation/constellationTypes';
import { dedupeLinks } from '../pensieveFormat';

/** The map's layout fields mean nothing in a list. Every item gets the same inert values so it can be handed to the inspector and the right-click menu, which were written for map nodes. */
function inertLayout() {
  return { ring: 3 as const, radius: 14, x: 0, y: 0, x3d: 0, y3d: 0, z3d: 0, isFocal: false, isVirtualHub: false };
}

/** An agent task also counts as open while any item that belongs to it is still open, so a task marked finished but with open items is not treated as abandoned. Same rule as the map. */
function isNodeOpen(raw: GraphViewNode): boolean {
  if (!isFinishedWorkState(raw.work_state)) return true;
  if (raw.entity_type !== 'agent_task') return false;
  return (raw.links ?? []).some((link) => link.work_state != null && !isFinishedWorkState(link.work_state));
}

/** An item the view returned, in the shape the inspector and the right-click menu take. */
export function listItemFromNode(raw: GraphViewNode, hubEntityTypes: ReadonlySet<string>): ConstellationNode {
  const tone = computeNodeTone(
    {
      entityType: raw.entity_type,
      waitingOnUser: raw.waiting_on_user,
      severityNum: raw.severity_num,
      priorityNum: raw.priority_num,
      workState: raw.work_state,
    },
    hubEntityTypes,
  );
  return {
    id: raw.id,
    entityType: raw.entity_type,
    displayName: raw.display_name,
    sourceRecordId: raw.source_record_id,
    ownerSessionId: raw.owner_session_id,
    canonicalKey: raw.canonical_key,
    workState: raw.work_state,
    waitingOnUser: raw.waiting_on_user,
    pendingAgentAction: Boolean(raw.pending_agent_action),
    paused: Boolean(raw.paused),
    unread: Boolean(raw.unread),
    decisionStaged: Boolean(raw.decision_staged),
    decisionPending: Boolean(raw.decision_pending),
    priorityNum: raw.priority_num,
    severityNum: raw.severity_num,
    effortNum: raw.effort_num,
    dueAt: raw.due_at,
    lastSyncedAt: raw.last_synced_at ?? null,
    lastActivityMs: parseActivityMs(raw.last_activity_at),
    createdMs: parseActivityMs(raw.created_at),
    nextFollowUpMs: followUpDueMs(raw.next_follow_up_at),
    isOpen: isNodeOpen(raw),
    openUrl: raw.open_url ?? null,
    summary: raw.summary,
    degree: raw.degree,
    hopDistance: raw.hop_distance ?? null,
    hasLocalWorkLinks: Boolean(raw.has_local_work_links),
    isOverdue: Boolean(raw.is_overdue),
    isStaleExternal: Boolean(raw.is_stale_external),
    tone,
    form: computeNodeForm(raw.entity_type, tone),
    isFinished: isFinishedWorkState(raw.work_state),
    attributes: raw.attributes ?? {},
    ...inertLayout(),
  };
}

/** An item the view did not return but an item in it links to. The inspector can show it as a neighbor and select it. */
export function listItemFromLink(link: GraphViewNodeLink, hubEntityTypes: ReadonlySet<string>): ConstellationNode {
  const waiting = Boolean(link.waiting_on_user);
  const workState = link.work_state ?? null;
  const tone = computeNodeTone(
    { entityType: link.entity_type, waitingOnUser: waiting, severityNum: null, priorityNum: null, workState },
    hubEntityTypes,
  );
  return {
    id: link.entity_id,
    entityType: link.entity_type,
    displayName: link.display_name,
    sourceRecordId: link.source_record_id,
    ownerSessionId: link.owner_session_id,
    canonicalKey: link.canonical_key,
    workState,
    waitingOnUser: waiting,
    pendingAgentAction: Boolean(link.pending_agent_action),
    paused: Boolean(link.paused),
    unread: Boolean(link.unread),
    decisionStaged: Boolean(link.decision_staged),
    decisionPending: Boolean(link.decision_pending),
    priorityNum: null,
    severityNum: null,
    effortNum: null,
    dueAt: null,
    summary: '',
    lastActivityMs: null,
    nextFollowUpMs: followUpDueMs(link.next_follow_up_at),
    isOpen: !isFinishedWorkState(workState),
    degree: 1,
    tone,
    form: computeNodeForm(link.entity_type, tone),
    isFinished: isFinishedWorkState(workState),
    attributes: {},
    ...inertLayout(),
  };
}

/** Every item the view returned, by id. */
export function listItemsById(nodes: readonly GraphViewNode[], hubEntityTypes: ReadonlySet<string>): Map<string, ConstellationNode> {
  return new Map(nodes.map((raw) => [raw.id, listItemFromNode(raw, hubEntityTypes)] as const));
}

/** One link of an item as a map edge, or null for a link back to the item itself. Same direction and id rules as the map. */
export function edgeOfLink(ownerId: string, link: GraphViewNodeLink): ConstellationEdge | null {
  const fromId = link.direction === 'outgoing' ? ownerId : link.entity_id;
  const toId = link.direction === 'outgoing' ? link.entity_id : ownerId;
  if (fromId === toId) return null;
  return {
    id: link.edge_id || `${fromId}:${toId}:${link.edge_type}`,
    fromId,
    toId,
    edgeType: link.edge_type,
    state: link.state || 'active',
    reason: link.reason || '',
    recordBacked: Boolean(link.record_backed),
  };
}

/** Every link of every returned item as an edge, for the view's highlight rules (which ask about neighbors). */
export function listEdgesOf(nodes: readonly GraphViewNode[]): ConstellationEdge[] {
  const edges = new Map<string, ConstellationEdge>();
  for (const raw of nodes) {
    for (const link of raw.links ?? []) {
      const edge = edgeOfLink(raw.id, link);
      if (edge && !edges.has(edge.id)) edges.set(edge.id, edge);
    }
  }
  return [...edges.values()];
}

export interface ItemNeighborhood {
  edges: ConstellationEdge[];
  nodeById: Map<string, ConstellationNode>;
}

/** What the inspector needs to draw an item's "Linked items" list: its edges, and every item on the other end of them (the returned item when the view has it, otherwise a stand-in built from the link). */
export function neighborhoodOf(
  raw: GraphViewNode,
  item: ConstellationNode,
  itemsById: ReadonlyMap<string, ConstellationNode>,
  hubEntityTypes: ReadonlySet<string>,
): ItemNeighborhood {
  const nodeById = new Map<string, ConstellationNode>([[item.id, item]]);
  const edges = new Map<string, ConstellationEdge>();
  for (const link of dedupeLinks(raw.links)) {
    const edge = edgeOfLink(raw.id, link);
    if (!edge) continue;
    if (!nodeById.has(link.entity_id)) {
      nodeById.set(link.entity_id, itemsById.get(link.entity_id) ?? listItemFromLink(link, hubEntityTypes));
    }
    edges.set(edge.id, edge);
  }
  return { edges: [...edges.values()], nodeById };
}
