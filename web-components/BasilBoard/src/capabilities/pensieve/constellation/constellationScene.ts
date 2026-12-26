import type { GraphViewNode, GraphViewResult } from '../pensieveApi';
import { layoutClusters } from './constellationClusterLayout';
import {
  computeNodeForm,
  computeNodeTone,
  isFinishedWorkState,
  ORBITAL_RINGS,
  resolveHubEntityTypes,
} from './constellationNodeModel';
import { detailCapsForLevel } from './constellationDetailLevels';
import { followUpDueMs } from './constellationFollowUp';
import type { ForceLayoutMemory } from './constellationForceLayout';
import { evaluateRenderRules } from './constellationRenderRules';
import { compareViewOrder, parseActivityMs } from './constellationRanking';
import { countSolarCandidates, layoutSolarSystem } from './constellationSolarLayout';
import type {
  ConstellationEdge,
  ConstellationLayoutInput,
  ConstellationMode,
  ConstellationNode,
  ConstellationScene,
} from './constellationTypes';

export type {
  ConstellationEdge,
  ConstellationForm,
  ConstellationMode,
  ConstellationNode,
  ConstellationRingSpec,
  ConstellationScene,
  ConstellationTone,
  DynamicLegendItem,
  ResolvedNodeRenderStyle,
} from './constellationTypes';
export { entityNeedsAnswer, isPausedAgentTask, isRunningAgentTask, nodeNeedsAttention, taskAwaitsUser } from './constellationNodeModel';

const MIN_PRIMARY_NODES = 110;

const OWNED_ITEM_ENTITY_TYPES: ReadonlySet<string> = new Set(['checklist_item', 'todo']);

/** True when the view's own filters already excluded the linked item, so drawing it as a placeholder would put back what the user filtered out. The state and recency filters describe the kinds of item the view lists, so a linked item of any other kind, such as the task a checklist item belongs to in a checklist view, is context and is never excluded. A link carries no activity time, so under a recency filter any listed-kind work item that was not returned counts as excluded. Items without a work state, such as people and topics, stay available as context hubs. */
function linkedItemExcludedByView(spec: GraphViewResult['spec'] | undefined, link: { entity_type: string; work_state?: string | null }): boolean {
  if (!spec) return false;
  // Steps and to-dos belong to the work they hang off, so they are never context: a view that lists only tasks still hides their finished steps, unless the view deliberately keeps finished steps on open tasks.
  if (spec.hide_finished && !spec.keep_finished_on_open_tasks && OWNED_ITEM_ENTITY_TYPES.has(link.entity_type) && isFinishedWorkState(link.work_state ?? null)) return true;
  if (spec.entity_types && spec.entity_types.length > 0 && !spec.entity_types.includes(link.entity_type)) return false;
  const workState = link.work_state ?? null;
  if (spec.hide_finished && isFinishedWorkState(workState)) return true;
  if (workState !== null && spec.work_states && spec.work_states.length > 0 && !spec.work_states.includes(workState)) return true;
  if (workState !== null && spec.active_within_days) return true;
  return false;
}

/** Open means not finished. An agent task also counts as open while any item that belongs to it is still open, so a task marked finished but with open items is not treated as abandoned. */
function isNodeOpen(raw: GraphViewNode): boolean {
  if (!isFinishedWorkState(raw.work_state)) return true;
  if (raw.entity_type !== 'agent_task') return false;
  return (raw.links ?? []).some((link) => link.work_state != null && !isFinishedWorkState(link.work_state));
}

/** Builds the scene graph: every loaded node, placeholder nodes for linked items that are not loaded (within budget), and deduplicated edges between them. */
function buildSceneGraph(
  result: GraphViewResult,
  maxNodes: number,
  placeholderBudget: number,
  hubEntityTypes: ReadonlySet<string>,
): { nodeMap: Map<string, ConstellationNode>; edgeMap: Map<string, ConstellationEdge> } {
  const nodeMap = new Map<string, ConstellationNode>();
  const edgeMap = new Map<string, ConstellationEdge>();

  const sortChosen = Boolean(result.spec?.sort_by);
  const registerPrimaryNode = (raw: GraphViewNode, index: number) => {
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
    nodeMap.set(raw.id, {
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
      sortRank: sortChosen ? index : null,
      nextFollowUpMs: followUpDueMs(raw.next_follow_up_at),
      isOpen: isNodeOpen(raw),
      openUrl: raw.open_url ?? null,
      summary: raw.summary,
      degree: raw.degree,
      hopDistance: raw.hop_distance ?? null,
      hasLocalWorkLinks: Boolean(raw.has_local_work_links),
      isOverdue: Boolean(raw.is_overdue),
      isStaleExternal: Boolean(raw.is_stale_external),
      ring: 2,
      radius: 14,
      tone,
      form: computeNodeForm(raw.entity_type, tone),
      isFinished: isFinishedWorkState(raw.work_state),
      x: 0,
      y: 0,
      x3d: 0,
      y3d: 0,
      z3d: 0,
      isFocal: false,
      isVirtualHub: false,
      attributes: raw.attributes ?? {},
    });
  };

  result.nodes.slice(0, maxNodes).forEach((raw, index) => registerPrimaryNode(raw, index));

  // Promote linked conceptual/meeting/contact hubs referenced in node.links so they can act as suns! The placeholder budget is spent on the items drawn first (the newest, or the user's chosen sort), so a task worked on recently keeps its items even when older tasks have far more of them.
  const promotionOrder = result.nodes.slice(0, maxNodes)
    .map((raw, index) => ({ raw, index, node: nodeMap.get(raw.id) }))
    .sort((a, b) => (a.node && b.node ? compareViewOrder(a.node, b.node) : 0) || a.index - b.index)
    .map((entry) => entry.raw);
  for (const raw of promotionOrder) {
    const parentActivityMs = nodeMap.get(raw.id)?.lastActivityMs ?? null;
    const orderedLinks = [...(raw.links ?? [])].sort((a, b) => Number(Boolean(b.waiting_on_user)) - Number(Boolean(a.waiting_on_user)));
    for (const link of orderedLinks) {
      if (!nodeMap.has(link.entity_id) && nodeMap.size < maxNodes + placeholderBudget && !linkedItemExcludedByView(result.spec, link)) {
        const linkWaiting = Boolean(link.waiting_on_user);
        const linkWorkState = link.work_state ?? null;
        const tone = computeNodeTone(
          {
            entityType: link.entity_type,
            waitingOnUser: linkWaiting,
            severityNum: null,
            priorityNum: null,
            workState: linkWorkState,
          },
          hubEntityTypes,
        );
        nodeMap.set(link.entity_id, {
          id: link.entity_id,
          entityType: link.entity_type,
          displayName: link.display_name,
          sourceRecordId: link.source_record_id,
          ownerSessionId: link.owner_session_id,
          canonicalKey: link.canonical_key,
          workState: linkWorkState,
          waitingOnUser: linkWaiting,
          // The marks the item wears when the view returns it itself, so an item drawn only from this link keeps its rings and dots.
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
          lastActivityMs: parentActivityMs,
          nextFollowUpMs: followUpDueMs(link.next_follow_up_at),
          isOpen: !isFinishedWorkState(linkWorkState),
          degree: 1,
          ring: 3,
          radius: 16,
          tone,
          form: computeNodeForm(link.entity_type, tone),
          isFinished: isFinishedWorkState(linkWorkState),
          x: 0,
          y: 0,
          x3d: 0,
          y3d: 0,
          z3d: 0,
          isFocal: false,
          isVirtualHub: true,
          attributes: {},
        });
      }
      const known = nodeMap.get(link.entity_id);
      if (known?.isVirtualHub && parentActivityMs !== null && (known.lastActivityMs ?? -Infinity) < parentActivityMs) {
        known.lastActivityMs = parentActivityMs;
      }
      if (nodeMap.has(link.entity_id)) {
        const fromId = link.direction === 'outgoing' ? raw.id : link.entity_id;
        const toId = link.direction === 'outgoing' ? link.entity_id : raw.id;
        const edgeId = link.edge_id || `${fromId}:${toId}:${link.edge_type}`;
        if (!edgeMap.has(edgeId) && fromId !== toId) {
          edgeMap.set(edgeId, {
            id: edgeId,
            fromId,
            toId,
            edgeType: link.edge_type,
            state: link.state || 'active',
            reason: link.reason || '',
            recordBacked: Boolean(link.record_backed),
          });
        }
      }
    }
  }

  for (const edge of result.edges ?? []) {
    if (nodeMap.has(edge.from_entity_id) && nodeMap.has(edge.to_entity_id) && edge.from_entity_id !== edge.to_entity_id) {
      if (!edgeMap.has(edge.id)) {
        edgeMap.set(edge.id, {
          id: edge.id,
          fromId: edge.from_entity_id,
          toId: edge.to_entity_id,
          edgeType: edge.edge_type,
          state: edge.state,
          reason: edge.reason,
          recordBacked: Boolean(edge.record_backed),
        });
      }
    }
  }

  return { nodeMap, edgeMap };
}

export function buildConstellationScene(
  result: GraphViewResult | null,
  options: {
    mode: ConstellationMode;
    focalNodeId?: string | null;
    maxNodes?: number;
    expandedNodeIds?: ReadonlySet<string> | null;
    /** How much to draw. Each level raises every layout cap together; see constellationDetailLevels. Defaults to the lowest level. */
    detailLevel?: number;
    /** The previous Global Clusters layout, so a rebuilt scene keeps existing nodes where they were. */
    previousLayout?: ForceLayoutMemory | null;
    /** How strongly Global Clusters pulls clusters together; see constellationGravity. Has no effect on the Solar System layout. */
    gravity?: number;
  },
): ConstellationScene {
  if (!result || result.nodes.length === 0) {
    return {
      mode: options.mode,
      focalNodeId: null,
      nodes: [],
      edges: [],
      rings: ORBITAL_RINGS,
      hubCandidates: [],
      dynamicLegendItems: [],
      linkedCountById: new Map(),
    };
  }

  // Every loaded item takes part in the scene; the layout caps decide what is drawn.
  const maxNodes = options.maxNodes ?? Math.max(MIN_PRIMARY_NODES, result.nodes.length);
  const caps = detailCapsForLevel(options.detailLevel ?? 0);
  const placeholderBudget = Math.max(caps.placeholderBudget, Math.ceil(maxNodes / 2));
  const expandedNodeIds = options.expandedNodeIds ?? new Set<string>();
  const hubEntityTypes = resolveHubEntityTypes(result);
  const { nodeMap, edgeMap } = buildSceneGraph(result, maxNodes, placeholderBudget, hubEntityTypes);

  // Recompute local scene degree for every node.
  const localDegree = new Map<string, number>();
  for (const edge of edgeMap.values()) {
    localDegree.set(edge.fromId, (localDegree.get(edge.fromId) ?? 0) + 1);
    localDegree.set(edge.toId, (localDegree.get(edge.toId) ?? 0) + 1);
  }
  for (const node of nodeMap.values()) {
    node.degree = Math.max(node.degree, localDegree.get(node.id) ?? 0);
  }

  const allNodes = Array.from(nodeMap.values());
  const allEdges = Array.from(edgeMap.values());

  // Rank hub candidates: prefer conceptual hubs with highest local degree, then highest-degree work nodes.
  const hubCandidates = [...allNodes]
    .sort((a, b) => {
      const aHub = hubEntityTypes.has(a.entityType) ? 1 : 0;
      const bHub = hubEntityTypes.has(b.entityType) ? 1 : 0;
      if (aHub !== bHub) return bHub - aHub;
      const aDeg = localDegree.get(a.id) ?? 0;
      const bDeg = localDegree.get(b.id) ?? 0;
      if (aDeg !== bDeg) return bDeg - aDeg;
      return b.degree - a.degree;
    })
    .slice(0, 20)
    .map((n) => ({
      id: n.id,
      displayName: n.displayName,
      entityType: n.entityType,
      degree: localDegree.get(n.id) ?? n.degree,
    }));

  const focalId =
    options.focalNodeId && nodeMap.has(options.focalNodeId)
      ? options.focalNodeId
      : (hubCandidates[0]?.id ?? allNodes[0]?.id ?? null);

  // Evaluate declarative view render_rules across all candidate nodes before ring/radius assignment so ring_override and scale apply cleanly.
  const dynamicLegendItemsAll = evaluateRenderRules(allNodes, allEdges, focalId, result.spec?.render_rules);

  const layoutInput: ConstellationLayoutInput = { allNodes, allEdges, nodeMap, localDegree, hubEntityTypes, expandedNodeIds, caps, previousLayout: options.previousLayout, gravity: options.gravity };
  const isSolar = options.mode === 'solar_system' && focalId !== null;
  const clusterLayout = isSolar ? null : layoutClusters(layoutInput);
  const visibleNodes = isSolar ? layoutSolarSystem(layoutInput, focalId) : (clusterLayout?.nodes ?? []);

  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  const visibleLabels = new Set(visibleNodes.flatMap((n) => n.renderStyle?.matchedRuleLabels ?? []));
  return {
    mode: isSolar ? 'solar_system' : 'clusters',
    focalNodeId: focalId,
    nodes: visibleNodes,
    edges: allEdges.filter((e) => visibleIds.has(e.fromId) && visibleIds.has(e.toId)),
    rings: isSolar ? ORBITAL_RINGS : [],
    hubCandidates,
    dynamicLegendItems: dynamicLegendItemsAll.filter((item) => visibleLabels.has(item.label)),
    linkedCountById: localDegree,
    candidateCount: isSolar ? countSolarCandidates(allNodes, allEdges, focalId) : allNodes.length,
    layoutMemory: clusterLayout?.memory,
  };
}

export function getSpotlightSets(
  scene: ConstellationScene,
  activeNodeId: string | null,
): { nodeIds: Set<string>; edgeIds: Set<string> } | null {
  if (!activeNodeId) return null;
  const nodeIds = new Set<string>([activeNodeId]);
  const edgeIds = new Set<string>();
  for (const edge of scene.edges) {
    if (edge.fromId === activeNodeId || edge.toId === activeNodeId) {
      edgeIds.add(edge.id);
      nodeIds.add(edge.fromId);
      nodeIds.add(edge.toId);
    }
  }
  return { nodeIds, edgeIds };
}
