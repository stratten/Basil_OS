import type { GraphViewResult } from '../pensieveApi';
import type {
  ConstellationForm,
  ConstellationNode,
  ConstellationRingSpec,
  ConstellationTone,
} from './constellationTypes';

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

export const WORK_ENTITY_TYPES = new Set(['agent_task', 'checklist_item', 'todo']);

export function resolveHubEntityTypes(result: GraphViewResult | null): Set<string> {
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
  { ring: 1, label: 'Needs You / Urgent', radius: 145 },
  { ring: 2, label: 'Active Work', radius: 255 },
  { ring: 3, label: 'Context & History', radius: 365 },
];

export function isFinishedWorkState(workState: string | null | undefined): boolean {
  return workState === 'done' || workState === 'canceled' || workState === 'archived';
}

/** An agent task that is running right now, which is when its status bubble would show the purple processing state if the task were open. The graph marks every unfinished task that is not waiting on the user as in progress, so this is that state; both canvases glow it. */
export function isRunningAgentTask(node: { entityType: string; workState?: string | null; paused?: boolean }): boolean {
  return node.entityType === 'agent_task' && node.workState === 'in_progress' && !node.paused;
}

/** An agent task that was paused, by the user or by a lost connection. The graph keeps it in progress, because it is neither finished nor waiting on the user, so it carries a separate flag. Both canvases draw the running ring and glow in gray. */
export function isPausedAgentTask(node: { entityType: string; workState?: string | null; paused?: boolean }): boolean {
  return node.entityType === 'agent_task' && node.workState === 'in_progress' && Boolean(node.paused);
}

/** An agent task that is paused on the user: a command or tool approval, a question, or a request for clarification. Both canvases draw a yellow core with an exclamation mark in it, the same orange "!" the task list shows beside such a task. Finished tasks never wait. */
export function taskAwaitsUser(node: { entityType: string; waitingOnUser: boolean; workState?: string | null }): boolean {
  return node.entityType === 'agent_task' && node.waitingOnUser && !isFinishedWorkState(node.workState);
}

/** Whether an item has a question the user has to answer, which is what the attention ring on both canvases means. A checklist step rings only while it has an open structured decision; other items, such as an agent task waiting for approval or input, ring while they wait on the user. Priority and severity do not ring by default (a view's render rules can add that), and finished items never ring. */
export function entityNeedsAnswer(node: {
  entityType: string;
  waitingOnUser: boolean;
  decisionPending?: boolean;
  workState?: string | null;
}): boolean {
  if (isFinishedWorkState(node.workState)) return false;
  if (node.entityType === 'checklist_item') return Boolean(node.decisionPending);
  return node.waitingOnUser;
}

/** The state ring an item shows on the map, in the map's own order of precedence: purple while an agent task runs, the same ring in gray while it is paused, a dashed blue ring once the user's answer is with the agent, a green ring for an open question whose answer is staged but not yet sent, and the amber ring for an open question with no answer yet. Anything that lists items beside the map reads this so the two cannot disagree. */
export type NodeStateRing = 'running' | 'paused' | 'sent' | 'staged' | 'decision';

export function nodeStateRing(node: {
  entityType: string;
  waitingOnUser: boolean;
  decisionPending?: boolean;
  decisionStaged?: boolean;
  pendingAgentAction?: boolean;
  paused?: boolean;
  workState?: string | null;
}): NodeStateRing | null {
  if (isRunningAgentTask(node)) return 'running';
  if (isPausedAgentTask(node)) return 'paused';
  if (node.pendingAgentAction) return 'sent';
  if (entityNeedsAnswer(node)) return node.decisionStaged ? 'staged' : 'decision';
  return null;
}

/** Whether an item stands out in full color: it is waiting on the user, or it is high priority or severity. Unlike `entityNeedsAnswer`, this is about visibility, not a question, so it does not draw a ring. Finished items never need the user. */
export function nodeNeedsAttention(node: {
  waitingOnUser: boolean;
  severityNum: number | null;
  priorityNum: number | null;
  workState?: string | null;
}): boolean {
  if (isFinishedWorkState(node.workState)) return false;
  return node.waitingOnUser || (node.severityNum ?? 0) >= 3 || (node.priorityNum ?? 0) >= 4;
}

export function computeNodeTone(
  node: {
    entityType: string;
    waitingOnUser: boolean;
    severityNum: number | null;
    priorityNum: number | null;
    workState?: string | null;
  },
  hubEntityTypes: ReadonlySet<string>,
): ConstellationTone {
  if (hubEntityTypes.has(node.entityType)) return 'hub';
  // The attention tone only promotes idle checklist steps to solid orbs; the ring alone signals attention on every type.
  if (node.entityType !== 'agent_task' && nodeNeedsAttention(node)) {
    return 'attention';
  }
  // Finished items keep their kind's tone; `isFinished` renders them as a faded version of it.
  if (WORK_ENTITY_TYPES.has(node.entityType)) {
    return 'active';
  }
  return 'context';
}

export function computeNodeForm(entityType: string, tone: ConstellationTone): ConstellationForm {
  // Checklist items that need the user keep the full-intensity orb and the needs-you ring; idle steps render as a lower-saturation orb with no ring.
  if (entityType === 'checklist_item') return tone === 'attention' ? 'orb' : 'step';
  if (entityType === 'todo') return 'todo';
  return 'orb';
}

export function computeNodeRadius(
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

/** Node radius after any render-rule scale. */
export function styledNodeRadius(node: ConstellationNode, isFocal: boolean, isHub: boolean): number {
  return Math.round(
    computeNodeRadius(node.effortNum, node.degree, isFocal, isHub) * (node.renderStyle?.scaleMultiplier ?? 1),
  );
}

export function assignOrbitRing(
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
