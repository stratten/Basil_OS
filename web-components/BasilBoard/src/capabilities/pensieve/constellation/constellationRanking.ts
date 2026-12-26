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

/** The order the user chose with the Sort control, or null when no sort is chosen. An item with no position (known only through a link) goes after every item that has one. */
export function compareChosenSort(a: ConstellationNode, b: ConstellationNode): number | null {
  const aRank = a.sortRank ?? null;
  const bRank = b.sortRank ?? null;
  if (aRank === null && bRank === null) return null;
  if (aRank === bRank) return 0;
  if (aRank === null) return 1;
  if (bRank === null) return -1;
  return aRank - bRank;
}

/** What decides which of two items is drawn first when there is not room for both: the user's sort when one is chosen, otherwise the newest activity. */
export function compareViewOrder(a: ConstellationNode, b: ConstellationNode): number {
  return compareChosenSort(a, b) ?? compareNewestFirst(a, b);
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
  const chosen = compareChosenSort(a, b);
  if (chosen !== null) {
    // The user asked for this order, so it replaces the open-work and recency rules below.
    if (chosen !== 0) return chosen;
  } else {
    const owns = flag(context.ownsOpenWork?.(b)) - flag(context.ownsOpenWork?.(a));
    if (owns !== 0) return owns;
    const open = flag(b.isOpen ?? !b.isFinished) - flag(a.isOpen ?? !a.isFinished);
    if (open !== 0) return open;
    const newest = compareNewestFirst(a, b);
    if (newest !== 0) return newest;
  }
  const waiting = flag(b.waitingOnUser) - flag(a.waitingOnUser);
  if (waiting !== 0) return waiting;
  const degree = (context.localDegree.get(b.id) ?? 0) - (context.localDegree.get(a.id) ?? 0);
  if (degree !== 0) return degree;
  return b.degree - a.degree;
}

/** Which items around a cluster center, or in the unattached ring, are drawn first when there are more than fit. Items waiting on you always come first, because they are why the map exists; then the newest activity (when the user has chosen a sort, that sort alone decides), then the existing tie-breakers. */
export function compareMemberRelevance(a: ConstellationNode, b: ConstellationNode): number {
  const chosen = compareChosenSort(a, b);
  // With a sort chosen, the sort alone decides; waiting items no longer jump ahead of it.
  if (chosen !== null && chosen !== 0) return chosen;
  const waiting = chosen === null ? flag(b.waitingOnUser) - flag(a.waitingOnUser) : 0;
  if (waiting !== 0) return waiting;
  const newest = chosen === null ? compareNewestFirst(a, b) : 0;
  if (newest !== 0) return newest;
  const styled = flag(Boolean(b.renderStyle?.matchedRuleLabels.length)) - flag(Boolean(a.renderStyle?.matchedRuleLabels.length));
  if (styled !== 0) return styled;
  return b.degree - a.degree;
}
