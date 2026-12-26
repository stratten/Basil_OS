import type { GraphRenderColor, GraphRenderGlow, GraphRenderRule } from '../pensieveApi';
import { fieldMatches } from '../fieldFilterMatch';
import type { ConstellationEdge, ConstellationNode, DynamicLegendItem } from './constellationTypes';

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
  if (typeof pred.decision_pending === 'boolean' && Boolean(node.decisionPending) !== pred.decision_pending) {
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
  if (pred.field_matches && pred.field_matches.length > 0) {
    const now = Date.now();
    if (!pred.field_matches.every((condition) => fieldMatches(node, condition, now))) return false;
  }
  return true;
}

/** Applies a view's declarative render rules to `nodes` in place (later rules win) and returns the legend entries for rules that matched. */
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
