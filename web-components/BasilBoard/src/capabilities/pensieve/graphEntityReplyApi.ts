import { getApiBaseUrl } from '../../services/api';

/** Entity types a reply can be sent to: an agent task (note, answer, or follow-up) and a checklist item (a decision or a message about it). */
const REPLYABLE_ENTITY_TYPES: ReadonlySet<string> = new Set(['agent_task', 'checklist_item']);

export function isReplyableEntityType(entityType: string): boolean {
  return REPLYABLE_ENTITY_TYPES.has(entityType);
}

export type EntityReplyMode = 'note' | 'answer' | 'follow_up' | 'paused' | 'decision' | 'submitted';

export interface EntityReplyProposal {
  prompt: string;
  input_type: 'yes_no' | 'selection' | 'choice' | 'text';
  options: string[];
  allow_multiple: boolean;
  details_markdown?: string;
  suggested?: { selected: string[]; text: string };
  revision: number;
}

export interface EntityReplyAnswer {
  selected: string[];
  text: string;
}

export interface EntityReplyContext {
  entity_id: string;
  entity_type: 'agent_task' | 'checklist_item';
  display_name: string;
  root_task_id: string;
  agent_task_id: string;
  task_status: string;
  mode: EntityReplyMode;
  max_chars: number;
  /** For a decision: pending (nothing chosen), staged (kept as a draft on the item), submitted (with the agent), or answered (the agent has acted on it). */
  decision_state?: 'pending' | 'staged' | 'submitted' | 'answered' | null;
  /** True when a submitted decision has not been read by any run, so the user can take it back to change it. */
  can_take_back?: boolean;
  item: {
    id: string;
    title: string;
    proposal?: EntityReplyProposal | null;
    decision?: { state?: string; proposal_revision?: number; answer?: EntityReplyAnswer } | null;
  } | null;
}

export type EntityReplyDelivery = 'note' | 'answer' | 'follow_up';

export interface EntityReplyResult {
  success: boolean;
  delivery: EntityReplyDelivery;
  agent_task_id: string;
  decision: boolean;
}

export class EntityReplyApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'EntityReplyApiError';
    this.status = status;
  }
}

async function readError(response: Response, fallback: string): Promise<EntityReplyApiError> {
  let detail = fallback;
  try {
    const body = await response.json();
    if (typeof body?.detail === 'string' && body.detail.trim()) detail = body.detail;
  } catch {
    // The body was not JSON; the fallback message stands.
  }
  return new EntityReplyApiError(response.status, detail);
}

export async function fetchEntityReplyContext(entityId: string): Promise<EntityReplyContext> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/entities/${encodeURIComponent(entityId)}/reply-context`);
  if (!response.ok) throw await readError(response, 'Could not load this item.');
  return (await response.json()) as EntityReplyContext;
}

export async function sendEntityReply(
  entityId: string,
  body: { text?: string; answer?: EntityReplyAnswer; proposalRevision?: number },
): Promise<EntityReplyResult> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/entities/${encodeURIComponent(entityId)}/reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(body.text !== undefined ? { text: body.text } : {}),
      ...(body.answer ? { answer: body.answer } : {}),
      ...(body.proposalRevision !== undefined ? { proposal_revision: body.proposalRevision } : {}),
    }),
  });
  if (!response.ok) throw await readError(response, 'Could not send your reply.');
  return (await response.json()) as EntityReplyResult;
}

export interface StagedReplyResult {
  success: boolean;
  staged: boolean;
}

export async function stageEntityReply(
  entityId: string,
  body: { text?: string; answer?: EntityReplyAnswer; proposalRevision?: number },
): Promise<StagedReplyResult> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/entities/${encodeURIComponent(entityId)}/reply-draft`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(body.text !== undefined ? { text: body.text } : {}),
      ...(body.answer ? { answer: body.answer } : {}),
      ...(body.proposalRevision !== undefined ? { proposal_revision: body.proposalRevision } : {}),
    }),
  });
  if (!response.ok) throw await readError(response, 'Could not stage your answer.');
  return (await response.json()) as StagedReplyResult;
}

export async function unstageEntityReply(entityId: string): Promise<void> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/entities/${encodeURIComponent(entityId)}/reply-draft`, { method: 'DELETE' });
  if (!response.ok) throw await readError(response, 'Could not take your staged answer back.');
}

/** Returns a submitted decision that no run is going to read to staged, so it can be changed and sent again. */
export async function takeBackEntityReply(entityId: string): Promise<void> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/entities/${encodeURIComponent(entityId)}/reply-take-back`, { method: 'POST' });
  if (!response.ok) throw await readError(response, 'Could not take your decision back.');
}

export interface SendStagedResult {
  success: boolean;
  /** One entry per task that received a message. */
  sent: Array<{ root_task_id: string; delivery: EntityReplyDelivery; agent_task_id: string; sent_entity_ids: string[] }>;
  /** Items that did not go out, with the reason. Their answers stay staged. */
  skipped: Array<{ entity_id: string; reason: string }>;
}

/** Sends plain replies (notes and words about unstructured items) together, one message per task, so several replies to one finished task start one follow-up instead of one each. */
export async function sendPlainReplies(replies: ReadonlyArray<{ entityId: string; text: string }>): Promise<SendStagedResult> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/replies/send-plain`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ replies: replies.map((reply) => ({ entity_id: reply.entityId, text: reply.text })) }),
  });
  if (!response.ok) throw await readError(response, 'Could not send your replies.');
  return (await response.json()) as SendStagedResult;
}

/** Sends the staged decisions among `entityIds`, one message per task. */
export async function sendStagedReplies(entityIds: readonly string[]): Promise<SendStagedResult> {
  const response = await fetch(`${getApiBaseUrl()}/api/v1/graph/replies/send-staged`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entity_ids: entityIds }),
  });
  if (!response.ok) throw await readError(response, 'Could not send your staged decisions.');
  return (await response.json()) as SendStagedResult;
}
