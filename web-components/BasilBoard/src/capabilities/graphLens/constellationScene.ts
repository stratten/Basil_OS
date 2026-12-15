import type {
  GraphRenderColor,
  GraphRenderGlow,
  GraphRenderRule,
  GraphViewNode,
  GraphViewResult,
} from './graphLensApi';

export type ConstellationMode = 'solar_system' | 'clusters';
export type ConstellationTone = 'hub' | 'attention' | 'active' | 'context' | 'done';

export interface ResolvedNodeRenderStyle {
  color: GraphRenderColor | null;
  glow: GraphRenderGlow;
  scaleMultiplier: number;
  opacity: number;
  ringOverride: 1 | 2 | 3 | null;
  matchedRuleLabels: string[];
}

export interface DynamicLegendItem {
  key: string;
  label: string;
  color: GraphRenderColor | null;
  glow: GraphRenderGlow;
}

export interface ConstellationNode {
  id: string;
  entityType: string;
  displayName: string;
  sourceRecordId?: string | null;
  ownerSessionId?: string | null;
  canonicalKey?: string | null;
  workState?: string | null;
  waitingOnUser: boolean;
  priorityNum: number | null;
  severityNum: number | null;
  effortNum: number | null;
  dueAt: string | null;
  lastSyncedAt?: string | null;
  openUrl?: string | null;
  summary: string;
  degree: number;
  hopDistance?: number | null;
  hasLocalWorkLinks?: boolean;
  isOverdue?: boolean;
  isStaleExternal?: boolean;
  ring: 0 | 1 | 2 | 3;
  radius: number;
  tone: ConstellationTone;
  renderStyle?: ResolvedNodeRenderStyle;
  x: number;
  y: number;
  x3d: number;
  y3d: number;
  z3d: number;
  isFocal: boolean;
  isVirtualHub: boolean;
  attributes: Record<string, unknown>;
}

export interface ConstellationEdge {
  id: string;
  fromId: string;
  toId: string;
  edgeType: string;
  state: string;
  reason: string;
}

export interface ConstellationRingSpec {
  ring: 1 | 2 | 3;
  label: string;
  radius: number;
  tiltX: number;
  tiltZ: number;
}

export interface ConstellationScene {
  mode: ConstellationMode;
  focalNodeId: string | null;
  nodes: ConstellationNode[];
  edges: ConstellationEdge[];
  rings: ConstellationRingSpec[];
  hubCandidates: Array<{ id: string; displayName: string; entityType: string; degree: number }>;
  dynamicLegendItems: DynamicLegendItem[];
}

const FALLBACK_HUB_ENTITY_TYPES = new Set([
  'client',
  'account',
  'project',
  'initiative',
  'matter',
  'person',
  'contact',
  'topic',
  'concept',
  'vendor',
  'deal',
  'workspace',
]);

const WORK_ENTITY_TYPES = new Set(['agent_task', 'checklist_item', 'todo']);

function resolveHubEntityTypes(result: GraphViewResult | null): Set<string> {
  const hubs = new Set<string>(FALLBACK_HUB_ENTITY_TYPES);
  for (const defn of result?.type_definitions ?? []) {
    if (defn.is_hub) {
      hubs.add(defn.type_key);
    } else {
      hubs.delete(defn.type_key);
    }
  }
  return hubs;
}

export const ORBITAL_RINGS: ConstellationRingSpec[] = [
  { ring: 1, label: 'Needs You / Urgent', radius: 145, tiltX: 0.24, tiltZ: -0.1 },
  { ring: 2, label: 'Active Work', radius: 255, tiltX: -0.18, tiltZ: 0.14 },
  { ring: 3, label: 'Context & History', radius: 365, tiltX: 0.12, tiltZ: 0.2 },
];

function computeNodeTone(
  node: {
    entityType: string;
    waitingOnUser: boolean;
    severityNum: number | null;
    priorityNum: number | null;
    workState?: string | null;
  },
  hubEntityTypes: Set<string>,
): ConstellationTone {
  if (hubEntityTypes.has(node.entityType)) return 'hub';
  if (node.waitingOnUser || (node.severityNum ?? 0) >= 3 || (node.priorityNum ?? 0) >= 4) {
    return 'attention';
  }
  if (node.workState === 'done' || node.workState === 'canceled' || node.workState === 'archived') {
    return 'done';
  }
  if (WORK_ENTITY_TYPES.has(node.entityType)) {
    return 'active';
  }
  return 'context';
}

function computeNodeRadius(
  effortNum: number | null,
  degree: number,
  isFocal: boolean,
  isHub: boolean,
): number {
  if (isFocal) return 30;
  if (isHub) return Math.min(25, 16 + Math.min(degree, 9));
  if (typeof effortNum === 'number' && Number.isFinite(effortNum) && effortNum > 0) {
    return Math.round(11 + Math.min(10, effortNum) * 1.4);
  }
  return Math.min(22, 12 + Math.min(degree, 6) * 1.3);
}

function assignOrbitRing(
  node: ConstellationNode,
  hasUrgentEdge: boolean,
  hasSuggestedOnly: boolean,
): 1 | 2 | 3 {
  if (
    node.waitingOnUser
    || (node.severityNum ?? 0) >= 3
    || (node.priorityNum ?? 0) >= 4
    || hasUrgentEdge
  ) {
    return 1;
  }
  if (
    !hasSuggestedOnly
    && WORK_ENTITY_TYPES.has(node.entityType)
    && node.workState !== 'done'
    && node.workState !== 'canceled'
    && node.workState !== 'archived'
  ) {
    return 2;
  }
  return 3;
}

function projectTo3dRing(angle: number, ringSpec: ConstellationRingSpec): [number, number, number] {
  const scale = 0.045;
  const r = ringSpec.radius * scale;
  const bx = Math.cos(angle) * r;
  const bz = Math.sin(angle) * r;
  // Tilt around X then Z so each ring orbits on its own distinct 3D plane.
  const y1 = -bz * Math.sin(ringSpec.tiltX);
  const z1 = bz * Math.cos(ringSpec.tiltX);
  const x2 = bx * Math.cos(ringSpec.tiltZ) - y1 * Math.sin(ringSpec.tiltZ);
  const y2 = bx * Math.sin(ringSpec.tiltZ) + y1 * Math.cos(ringSpec.tiltZ);
  return [x2, y2, z1];
}

function matchesRenderRule(
  node: ConstellationNode,
  rule: GraphRenderRule,
  neighborIdsByNode: Map<string, Set<string>>,
): boolean {
  const pred = rule.when;
  if (!pred) return false;
  if (pred.entity_types && pred.entity_types.length > 0 && !pred.entity_types.includes(node.entityType)) {
    return false;
  }
  if (pred.entity_ids && pred.entity_ids.length > 0 && !pred.entity_ids.includes(node.id)) {
    return false;
  }
  if (pred.work_states && pred.work_states.length > 0) {
    if (!node.workState || !pred.work_states.includes(node.workState)) return false;
  }
  if (typeof pred.waiting_on_user === 'boolean' && node.waitingOnUser !== pred.waiting_on_user) {
    return false;
  }
  if (typeof pred.overdue === 'boolean' && Boolean(node.isOverdue) !== pred.overdue) {
    return false;
  }
  if (typeof pred.priority_gte === 'number' && (node.priorityNum ?? -Infinity) < pred.priority_gte) {
    return false;
  }
  if (typeof pred.severity_gte === 'number' && (node.severityNum ?? -Infinity) < pred.severity_gte) {
    return false;
  }
  if (typeof pred.effort_gte === 'number' && (node.effortNum ?? -Infinity) < pred.effort_gte) {
    return false;
  }
  if (typeof pred.hop_distance_eq === 'number' && node.hopDistance !== pred.hop_distance_eq) {
    return false;
  }
  if (typeof pred.hop_distance_lte === 'number') {
    if (typeof node.hopDistance !== 'number' || node.hopDistance > pred.hop_distance_lte) return false;
  }
  if (typeof pred.degree_gte === 'number' && node.degree < pred.degree_gte) {
    return false;
  }
  if (typeof pred.has_local_work_links === 'boolean' && Boolean(node.hasLocalWorkLinks) !== pred.has_local_work_links) {
    return false;
  }
  if (typeof pred.is_stale_external === 'boolean' && Boolean(node.isStaleExternal) !== pred.is_stale_external) {
    return false;
  }
  if (pred.linked_to_entity_ids && pred.linked_to_entity_ids.length > 0) {
    const nbs = neighborIdsByNode.get(node.id);
    if (!nbs || !pred.linked_to_entity_ids.some((tid) => nbs.has(tid))) return false;
  }
  if (pred.attribute_matches && pred.attribute_matches.length > 0) {
    const attrs = node.attributes ?? {};
    for (const am of pred.attribute_matches) {
      const actual = attrs[am.key];
      const op = am.op ?? 'eq';
      const isMissing = actual === undefined || actual === null || actual === '';
      if (op === 'missing') {
        if (!isMissing) return false;
      } else if (op === 'exists') {
        if (isMissing) return false;
      } else if (op === 'eq') {
        if (String(actual ?? '').toLowerCase() !== String(am.value ?? '').toLowerCase()) return false;
      } else if (op === 'neq') {
        if (String(actual ?? '').toLowerCase() === String(am.value ?? '').toLowerCase()) return false;
      } else if (op === 'in') {
        const list = Array.isArray(am.value) ? am.value.map((v) => String(v).toLowerCase()) : [];
        if (isMissing || !list.includes(String(actual).toLowerCase())) return false;
      }
    }
  }
  return true;
}

export function evaluateRenderRules(
  nodes: ConstellationNode[],
  edges: ConstellationEdge[],
  focalId: string | null,
  rules: GraphRenderRule[] | undefined,
): DynamicLegendItem[] {
  if (!rules || rules.length === 0) return [];
  const sortedRules = [...rules].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));

  // Build neighbor lookup and fill in BFS hopDistance if not supplied by backend.
  const neighborIdsByNode = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (!neighborIdsByNode.has(edge.fromId)) neighborIdsByNode.set(edge.fromId, new Set());
    if (!neighborIdsByNode.has(edge.toId)) neighborIdsByNode.set(edge.toId, new Set());
    neighborIdsByNode.get(edge.fromId)!.add(edge.toId);
    neighborIdsByNode.get(edge.toId)!.add(edge.fromId);
  }
  if (focalId) {
    const hops = new Map<string, number>([[focalId, 0]]);
    const queue = [focalId];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      const d = hops.get(curr)!;
      if (d >= 5) continue;
      for (const nb of neighborIdsByNode.get(curr) ?? []) {
        if (!hops.has(nb)) {
          hops.set(nb, d + 1);
          queue.push(nb);
        }
      }
    }
    for (const node of nodes) {
      if (node.hopDistance === undefined || node.hopDistance === null) {
        node.hopDistance = hops.get(node.id) ?? null;
      }
    }
  }

  const matchedLegendMap = new Map<string, DynamicLegendItem>();
  for (const node of nodes) {
    let color: GraphRenderColor | null = null;
    let glow: GraphRenderGlow = 'none';
    let scaleMultiplier = 1;
    let opacity = 1;
    let ringOverride: 1 | 2 | 3 | null = null;
    const matchedRuleLabels: string[] = [];

    for (let idx = 0; idx < sortedRules.length; idx += 1) {
      const rule = sortedRules[idx];
      if (!matchesRenderRule(node, rule, neighborIdsByNode)) continue;
      const st = rule.style ?? {};
      if (st.color) color = st.color;
      if (st.glow) glow = st.glow;
      if (typeof st.scale === 'number' && Number.isFinite(st.scale)) {
        scaleMultiplier = Math.max(0.6, Math.min(2.0, st.scale));
      }
      if (typeof st.opacity === 'number' && Number.isFinite(st.opacity)) {
        opacity = Math.max(0.15, Math.min(1.0, st.opacity));
      }
      if (st.ring_override === 1 || st.ring_override === 2 || st.ring_override === 3) {
        ringOverride = st.ring_override;
      }
      const cleanLabel = (rule.label || '').trim();
      if (cleanLabel) {
        matchedRuleLabels.push(cleanLabel);
        const key = rule.id || `${idx}:${cleanLabel}`;
        if (!matchedLegendMap.has(key)) {
          matchedLegendMap.set(key, {
            key,
            label: cleanLabel,
            color: st.color ?? null,
            glow: st.glow ?? 'none',
          });
        }
      }
    }

    if (
      color !== null
      || glow !== 'none'
      || scaleMultiplier !== 1
      || opacity !== 1
      || ringOverride !== null
      || matchedRuleLabels.length > 0
    ) {
      node.renderStyle = {
        color,
        glow,
        scaleMultiplier,
        opacity,
        ringOverride,
        matchedRuleLabels,
      };
    }
  }
  return Array.from(matchedLegendMap.values());
}

export function buildConstellationScene(
  result: GraphViewResult | null,
  options: {
    mode: ConstellationMode;
    focalNodeId?: string | null;
    maxNodes?: number;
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
    };
  }

  const maxNodes = options.maxNodes ?? 110;
  const hubEntityTypes = resolveHubEntityTypes(result);
  const nodeMap = new Map<string, ConstellationNode>();
  const edgeMap = new Map<string, ConstellationEdge>();

  const registerPrimaryNode = (raw: GraphViewNode) => {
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
      priorityNum: raw.priority_num,
      severityNum: raw.severity_num,
      effortNum: raw.effort_num,
      dueAt: raw.due_at,
      lastSyncedAt: raw.last_synced_at ?? null,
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

  for (const raw of result.nodes.slice(0, maxNodes)) {
    registerPrimaryNode(raw);
  }

  // Promote linked conceptual/meeting/contact hubs referenced in node.links so they can act as suns!
  for (const raw of result.nodes.slice(0, maxNodes)) {
    for (const link of raw.links ?? []) {
      if (!nodeMap.has(link.entity_id) && nodeMap.size < maxNodes + 35) {
        const tone = computeNodeTone(
          {
            entityType: link.entity_type,
            waitingOnUser: false,
            severityNum: null,
            priorityNum: null,
            workState: null,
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
          workState: null,
          waitingOnUser: false,
          priorityNum: null,
          severityNum: null,
          effortNum: null,
          dueAt: null,
          summary: '',
          degree: 1,
          ring: 3,
          radius: 16,
          tone,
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
        });
      }
    }
  }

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
    .slice(0, 10)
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

  if (options.mode === 'solar_system' && focalId) {
    const focalNode = nodeMap.get(focalId)!;
    focalNode.isFocal = true;
    focalNode.ring = 0;
    focalNode.radius = Math.round(
      computeNodeRadius(focalNode.effortNum, focalNode.degree, true, hubEntityTypes.has(focalNode.entityType))
      * (focalNode.renderStyle?.scaleMultiplier ?? 1),
    );
    focalNode.x = 0;
    focalNode.y = 0;
    focalNode.x3d = 0;
    focalNode.y3d = 0;
    focalNode.z3d = 0;

    // Prioritize direct neighbors of focal node, then remaining top nodes so the canvas stays readable.
    const neighborEdges = new Map<string, ConstellationEdge[]>();
    for (const edge of allEdges) {
      if (edge.fromId === focalId) {
        neighborEdges.set(edge.toId, [...(neighborEdges.get(edge.toId) ?? []), edge]);
      } else if (edge.toId === focalId) {
        neighborEdges.set(edge.fromId, [...(neighborEdges.get(edge.fromId) ?? []), edge]);
      }
    }

    const directNeighbors = allNodes.filter((n) => n.id !== focalId && neighborEdges.has(n.id));
    const others = allNodes
      .filter((n) => n.id !== focalId && !neighborEdges.has(n.id))
      .slice(0, Math.max(0, 48 - directNeighbors.length));
    const visibleOrbiters = [...directNeighbors, ...others];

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
      node.radius = Math.round(
        computeNodeRadius(
          node.effortNum,
          node.degree,
          false,
          hubEntityTypes.has(node.entityType),
        ) * (node.renderStyle?.scaleMultiplier ?? 1),
      );
      buckets[ring].push(node);
    }

    for (const ringSpec of ORBITAL_RINGS) {
      const list = buckets[ringSpec.ring];
      const count = list.length;
      if (count === 0) continue;
      const angleOffset = ringSpec.ring === 1 ? -Math.PI / 2 : ringSpec.ring === 2 ? -Math.PI / 3 : -Math.PI / 5;
      list.forEach((node, idx) => {
        const angle = angleOffset + (idx / count) * Math.PI * 2;
        const radialStagger = count > 14 ? (idx % 2 === 0 ? -16 : 16) : 0;
        const effectiveRadius = ringSpec.radius + radialStagger;
        node.x = Math.cos(angle) * effectiveRadius;
        node.y = Math.sin(angle) * effectiveRadius;
        const [x3d, y3d, z3d] = projectTo3dRing(angle, { ...ringSpec, radius: effectiveRadius });
        node.x3d = x3d;
        node.y3d = y3d;
        node.z3d = z3d;
      });
    }

    const visibleNodes = [focalNode, ...visibleOrbiters];
    const visibleIds = new Set(visibleNodes.map((n) => n.id));
    const visibleLabels = new Set(visibleNodes.flatMap((n) => n.renderStyle?.matchedRuleLabels ?? []));
    return {
      mode: 'solar_system',
      focalNodeId: focalId,
      nodes: visibleNodes,
      edges: allEdges.filter((e) => visibleIds.has(e.fromId) && visibleIds.has(e.toId)),
      rings: ORBITAL_RINGS,
      hubCandidates,
      dynamicLegendItems: dynamicLegendItemsAll.filter((item) => visibleLabels.has(item.label)),
    };
  }

  // Global Multi-Hub Cluster Layout
  const macroHubs = hubCandidates.slice(0, 6).map((h) => nodeMap.get(h.id)!).filter(Boolean);
  const macroHubIds = new Set(macroHubs.map((h) => h.id));
  const macroRadius = macroHubs.length <= 1 ? 0 : 250;

  macroHubs.forEach((hub, idx) => {
    const angle = -Math.PI / 2 + (idx / Math.max(1, macroHubs.length)) * Math.PI * 2;
    hub.isFocal = idx === 0;
    hub.ring = 0;
    hub.radius = Math.round(
      computeNodeRadius(hub.effortNum, hub.degree, false, true) * (hub.renderStyle?.scaleMultiplier ?? 1),
    );
    hub.x = Math.cos(angle) * macroRadius;
    hub.y = Math.sin(angle) * macroRadius;
    hub.x3d = hub.x * 0.045;
    hub.y3d = ((idx % 3) - 1) * 2.4;
    hub.z3d = hub.y * 0.045;
  });

  const childrenByHub = new Map<string, ConstellationNode[]>();
  const unclustered: ConstellationNode[] = [];
  for (const node of allNodes) {
    if (macroHubIds.has(node.id)) continue;
    const parentEdge = allEdges.find(
      (e) =>
        (e.fromId === node.id && macroHubIds.has(e.toId))
        || (e.toId === node.id && macroHubIds.has(e.fromId)),
    );
    if (parentEdge) {
      const parentId = macroHubIds.has(parentEdge.fromId) ? parentEdge.fromId : parentEdge.toId;
      childrenByHub.set(parentId, [...(childrenByHub.get(parentId) ?? []), node]);
    } else {
      unclustered.push(node);
    }
  }

  for (const hub of macroHubs) {
    const kids = (childrenByHub.get(hub.id) ?? []).slice(0, 14);
    kids.forEach((kid, idx) => {
      const angle = (idx / Math.max(1, kids.length)) * Math.PI * 2;
      const subR = 76 + (idx % 2) * 28;
      kid.ring = kid.renderStyle?.ringOverride ?? (kid.waitingOnUser ? 1 : 2);
      kid.radius = Math.round(
        computeNodeRadius(kid.effortNum, kid.degree, false, false) * (kid.renderStyle?.scaleMultiplier ?? 1),
      );
      kid.x = hub.x + Math.cos(angle) * subR;
      kid.y = hub.y + Math.sin(angle) * subR;
      kid.x3d = kid.x * 0.045;
      kid.y3d = hub.y3d + Math.sin(angle * 2) * 1.4;
      kid.z3d = kid.y * 0.045;
    });
  }

  unclustered.slice(0, 24).forEach((node, idx, arr) => {
    const angle = (idx / Math.max(1, arr.length)) * Math.PI * 2;
    const r = 395;
    node.ring = node.renderStyle?.ringOverride ?? 3;
    node.radius = Math.round(
      computeNodeRadius(node.effortNum, node.degree, false, false) * (node.renderStyle?.scaleMultiplier ?? 1),
    );
    node.x = Math.cos(angle) * r;
    node.y = Math.sin(angle) * r;
    node.x3d = node.x * 0.045;
    node.y3d = -2.2;
    node.z3d = node.y * 0.045;
  });

  const laidOut = [
    ...macroHubs,
    ...macroHubs.flatMap((h) => (childrenByHub.get(h.id) ?? []).slice(0, 14)),
    ...unclustered.slice(0, 24),
  ];
  const visibleIds = new Set(laidOut.map((n) => n.id));
  const visibleLabels = new Set(laidOut.flatMap((n) => n.renderStyle?.matchedRuleLabels ?? []));
  return {
    mode: 'clusters',
    focalNodeId: focalId,
    nodes: laidOut,
    edges: allEdges.filter((e) => visibleIds.has(e.fromId) && visibleIds.has(e.toId)),
    rings: [],
    hubCandidates,
    dynamicLegendItems: dynamicLegendItemsAll.filter((item) => visibleLabels.has(item.label)),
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
