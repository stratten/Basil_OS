import type { ConstellationNode } from './constellationTypes';

/** Milliseconds for a UTC ISO timestamp, or null when it is missing or unreadable. */
export function parseActivityMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Newest first, strictly. An item with no time goes after every item that has one. */
export function compareNewestFirst(a: ConstellationNode, b: ConstellationNode): number {
  const aTime = a.lastActivityMs ?? null;
  const bTime = b.lastActivityMs ?? null;
  if (aTime === bTime) return 0;
  if (aTime === null) return 1;
  if (bTime === null) return -1;
  return bTime - aTime;
}

function flag(value: boolean | undefined): number {
  return value ? 1 : 0;
}

/** Which agent tasks and conceptual hubs become cluster centers when there are more than fit: top-level items first, then a task that owns open items (those items are drawn around their task, so a task that owns open work has to be a center), then open ones, then the newest activity, then the existing tie-breakers (waiting on you, links). A task worked on three days ago with four open decisions outranks one from two months ago with fifty items, which is far more likely to be on the back burner. */
export function compareHubRelevance(
  a: ConstellationNode,
  b: ConstellationNode,
  context: {
    isTopLevel: (node: ConstellationNode) => boolean;
    localDegree: ReadonlyMap<string, number>;
    /** A task that owns at least one item that is not finished. */
    ownsOpenWork?: (node: ConstellationNode) => boolean;
  },
): number {
  const top = flag(context.isTopLevel(b)) - flag(context.isTopLevel(a));
  if (top !== 0) return top;
  const owns = flag(context.ownsOpenWork?.(b)) - flag(context.ownsOpenWork?.(a));
  if (owns !== 0) return owns;
  const open = flag(b.isOpen ?? !b.isFinished) - flag(a.isOpen ?? !a.isFinished);
  if (open !== 0) return open;
  const newest = compareNewestFirst(a, b);
  if (newest !== 0) return newest;
  const waiting = flag(b.waitingOnUser) - flag(a.waitingOnUser);
  if (waiting !== 0) return waiting;
  const degree = (context.localDegree.get(b.id) ?? 0) - (context.localDegree.get(a.id) ?? 0);
  if (degree !== 0) return degree;
  return b.degree - a.degree;
}

/** Which items around a cluster center, or in the unattached ring, are drawn first when there are more than fit. Items waiting on you always come first, because they are why the map exists; then the newest activity, then the existing tie-breakers. */
export function compareMemberRelevance(a: ConstellationNode, b: ConstellationNode): number {
  const waiting = flag(b.waitingOnUser) - flag(a.waitingOnUser);
  if (waiting !== 0) return waiting;
  const newest = compareNewestFirst(a, b);
  if (newest !== 0) return newest;
  const styled = flag(Boolean(b.renderStyle?.matchedRuleLabels.length)) - flag(Boolean(a.renderStyle?.matchedRuleLabels.length));
  if (styled !== 0) return styled;
  return b.degree - a.degree;
}
