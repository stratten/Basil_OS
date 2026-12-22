import type { GraphViewNode } from '../pensieveApi';
import { entityNeedsAnswer } from './constellationNodeModel';

/** "decisions" steps through the items that carry the attention ring, the ones with an open question for the user; "all" also includes every other item that is merely waiting on the user. */
export type TriageScope = 'decisions' | 'all';

export interface TriageCandidate {
  id: string;
  displayName: string;
  entityType: string;
  needsAnswer: boolean;
}

function isWaitingForUser(node: GraphViewNode): boolean {
  return node.waiting_on_user && !node.pending_agent_action;
}

/** Whether the item has an open question for the user, using the same rule as the ring so triage and the map always agree. */
export function nodeNeedsAnswerForTriage(node: GraphViewNode): boolean {
  return (
    isWaitingForUser(node)
    && entityNeedsAnswer({
      entityType: node.entity_type,
      waitingOnUser: node.waiting_on_user,
      decisionPending: Boolean(node.decision_pending),
      workState: node.work_state,
    })
  );
}

/** Counts for the two triage buttons, taken from the whole view's result so the numbers do not change as the map re-centers. */
export function triageCounts(nodes: readonly GraphViewNode[]): { decisions: number; all: number } {
  let decisions = 0;
  let all = 0;
  for (const node of nodes) {
    if (!isWaitingForUser(node)) continue;
    all += 1;
    if (nodeNeedsAnswerForTriage(node)) decisions += 1;
  }
  return { decisions, all };
}

/** The triage list for a scope: open decisions first, then (for "all") the rest, each group by priority and then name. */
export function buildTriageList(nodes: readonly GraphViewNode[], scope: TriageScope): TriageCandidate[] {
  return nodes
    .filter((node) => (scope === 'decisions' ? nodeNeedsAnswerForTriage(node) : isWaitingForUser(node)))
    .map((node) => ({ node, needsAnswer: nodeNeedsAnswerForTriage(node) }))
    .sort(
      (a, b) =>
        Number(b.needsAnswer) - Number(a.needsAnswer)
        || (b.node.priority_num ?? -1) - (a.node.priority_num ?? -1)
        || a.node.display_name.localeCompare(b.node.display_name),
    )
    .map(({ node, needsAnswer }) => ({
      id: node.id,
      displayName: node.display_name,
      entityType: node.entity_type,
      needsAnswer,
    }));
}
