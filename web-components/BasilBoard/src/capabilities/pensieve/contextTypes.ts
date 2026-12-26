import type { GraphViewResult } from './pensieveApi';

/** Every entity type that is drawn for a result: the types of the items the view returned, and the types of the items they link to, which the map draws as context hubs and neighbors. Sorted so the menu order does not depend on load order. */
export function renderedEntityTypes(result: GraphViewResult | null | undefined): string[] {
  const types = new Set<string>();
  for (const node of result?.nodes ?? []) {
    types.add(node.entity_type);
    for (const link of node.links ?? []) types.add(link.entity_type);
  }
  return [...types].sort();
}

/** The rendered types that are not among the types the view lists, which is what the user sees as "context". */
export function contextEntityTypes(result: GraphViewResult | null | undefined, viewTypes: readonly string[]): string[] {
  return renderedEntityTypes(result).filter((type) => !viewTypes.includes(type));
}

/** The result with every item of the hidden types removed: the items themselves, the edges that touch them, the links that point at them (so no placeholder hub is drawn for one), and their place in the groups. Nothing hidden returns the same object, so memoized consumers do not rebuild. */
export function omitHiddenTypes(result: GraphViewResult, hidden: readonly string[]): GraphViewResult {
  if (hidden.length === 0) return result;
  const hiddenSet = new Set(hidden);
  const removedIds = new Set(result.nodes.filter((node) => hiddenSet.has(node.entity_type)).map((node) => node.id));
  const hiddenLinkIds = new Set<string>();
  for (const node of result.nodes) {
    for (const link of node.links ?? []) if (hiddenSet.has(link.entity_type)) hiddenLinkIds.add(link.entity_id);
  }
  const isGone = (id: string) => removedIds.has(id) || hiddenLinkIds.has(id);

  const nodes = result.nodes
    .filter((node) => !removedIds.has(node.id))
    .map((node) => {
      const links = node.links;
      if (!links || !links.some((link) => hiddenSet.has(link.entity_type) || removedIds.has(link.entity_id))) return node;
      return { ...node, links: links.filter((link) => !hiddenSet.has(link.entity_type) && !removedIds.has(link.entity_id)) };
    });
  const edges = result.edges.filter((edge) => !isGone(edge.from_entity_id) && !isGone(edge.to_entity_id));
  const groups = result.groups
    .map((group) => ({ ...group, node_ids: group.node_ids.filter((id) => !removedIds.has(id)) }))
    .filter((group) => group.node_ids.length > 0);

  return {
    ...result,
    nodes,
    edges,
    groups,
    stats: { ...result.stats, node_count: nodes.length, edge_count: edges.length, group_count: groups.length },
  };
}
