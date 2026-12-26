import { request } from './api';

export type ChecklistStatus = 'pending' | 'in_progress' | 'waiting_external' | 'waiting_user' | 'done' | 'dropped';

export interface ChecklistCounts {
  total: number;
  done: number;
  open: number;
  waiting_user: number;
  waiting_external: number;
  required_open: number;
  /** Items whose proposal still waits on the user's answer, staged or not. */
  decisions_open: number;
}

export interface ChecklistRef {
  id: string;
  item_id: string;
  role: string;
  ref_kind: string;
  source_system: string;
  source_scope: string;
  external_id: string;
  label: string;
  open_url: string | null;
  added_by: string | null;
  last_known_status: string | null;
  last_known_at: string | null;
}

export type ProposalInputType = 'yes_no' | 'selection' | 'choice' | 'text';

export interface ChecklistAnswer {
  selected: string[];
  text: string;
}

/** A decision Basil asked the user to make on an item. `revision` rises each time Basil replaces it. */
export interface ChecklistProposal {
  prompt: string;
  input_type: ProposalInputType;
  options: string[];
  allow_multiple: boolean;
  details_markdown: string;
  suggested: ChecklistAnswer;
  /** One sentence on why only the user can decide this. Cards raised before it existed lack it. */
  why_user_decides?: string;
  revision: number;
  proposed_at: string;
  proposed_by_task_id: string;
}

/** The user's answer to a proposal. `staged` is saved but not yet sent; `submitted` has been handed to Basil. */
export interface ChecklistDecision {
  state: 'staged' | 'submitted';
  answer: ChecklistAnswer;
  proposal_revision: number;
  decided_at: string;
  submitted_at?: string;
}

export interface ChecklistItem {
  id: string;
  origin: string;
  title: string;
  detail: string;
  status: ChecklistStatus;
  /** Set to 'inferred' when Basil closed the item on judgment rather than on evidence; empty otherwise. */
  done_basis: string;
  required: boolean;
  note: string;
  waiting_on: string;
  recheck_at: string | null;
  sort_order: number;
  work_item_id: string | null;
  carried_from_item_id: string | null;
  archived_at: string | null;
  revision: number;
  created_by_task_id: string | null;
  updated_by_task_id: string | null;
  created_at: string;
  updated_at: string;
  refs: ChecklistRef[];
  proposal: ChecklistProposal | null;
  decision: ChecklistDecision | null;
}

export interface ChecklistNotes {
  content: string;
  revision: number;
  updated_by: string | null;
  updated_at: string | null;
  carried_from_task_id: string | null;
}

export interface ChecklistSnapshot {
  root_task_id: string;
  exists: boolean;
  closed_at: string | null;
  items: ChecklistItem[];
  counts: ChecklistCounts;
  notes: ChecklistNotes;
  notes_max_chars: number;
}

export interface ChecklistEvent {
  id: string;
  item_id: string;
  agent_task_id: string | null;
  kind: string;
  actor: string;
  text: string;
  created_at: string;
}

export interface ChecklistCapturedAction {
  service: string;
  method: string;
  execution_state: string;
  verification_status: string;
  material_write: boolean;
  created_at: string;
}

export interface ChecklistItemLog {
  item_id: string;
  events: ChecklistEvent[];
  captured: ChecklistCapturedAction[];
}

export interface ChecklistItemDraft {
  title: string;
  detail?: string;
  required?: boolean;
  status?: ChecklistStatus;
  waiting_on?: string;
}

export interface ChecklistItemChanges {
  title?: string;
  detail?: string;
  status?: ChecklistStatus;
  required?: boolean;
  note?: string;
  waiting_on?: string;
  recheck_at?: string;
  expected_revision?: number;
}

function base(rootTaskId: string): string {
  return `/api/v1/agent-tasks/${encodeURIComponent(rootTaskId)}/checklist`;
}

/** The server answers 409 when the item or notes changed after the revision the caller held. */
export function isChecklistConflict(error: unknown): boolean {
  return error instanceof Error && /\(409\)$/.test(error.message);
}

export function getChecklist(taskId: string): Promise<ChecklistSnapshot> {
  return request('GET', base(taskId));
}

export function getChecklistItemLog(taskId: string, itemId: string): Promise<ChecklistItemLog> {
  return request('GET', `${base(taskId)}/items/${encodeURIComponent(itemId)}/log`);
}

export function addChecklistItem(taskId: string, draft: ChecklistItemDraft): Promise<{ created: boolean; duplicate: boolean; item: ChecklistItem }> {
  return request('POST', `${base(taskId)}/items`, draft);
}

export function updateChecklistItem(taskId: string, itemId: string, changes: ChecklistItemChanges): Promise<{ item: ChecklistItem; changed: boolean }> {
  return request('PATCH', `${base(taskId)}/items/${encodeURIComponent(itemId)}`, changes);
}

export function archiveChecklistItem(taskId: string, itemId: string, archived: boolean): Promise<{ item: ChecklistItem }> {
  return request('POST', `${base(taskId)}/items/${encodeURIComponent(itemId)}/archive`, { archived });
}

export interface DeletedChecklistItem {
  deleted: boolean;
  item_id: string;
  title: string;
  links_removed: number;
  refs_removed: number;
}

/** Permanently deletes an item with its references, step log, and graph links. The server never refuses it for a pending decision or shared use. */
export function deleteChecklistItem(taskId: string, itemId: string): Promise<DeletedChecklistItem> {
  return request('DELETE', `${base(taskId)}/items/${encodeURIComponent(itemId)}`);
}

export function closeChecklist(taskId: string, closed: boolean): Promise<{ closed_at: string | null }> {
  return request('POST', `${base(taskId)}/close`, { closed });
}

export function saveChecklistNotes(taskId: string, content: string, expectedRevision: number): Promise<{ notes: ChecklistNotes }> {
  return request('PUT', `${base(taskId)}/notes`, { content, expected_revision: expectedRevision });
}

export function offerChecklistItemAsTodo(taskId: string, itemId: string): Promise<{ todo_id: string; status: string }> {
  return request('POST', `${base(taskId)}/items/${encodeURIComponent(itemId)}/todo`, {});
}

/** One composed message of decisions, with the ids of the items it carries. */
export interface DecisionMessage {
  text: string;
  item_ids: string[];
}

export interface DecisionSkip {
  item_id: string;
  reason: string;
}

export function stageChecklistDecision(
  taskId: string,
  itemId: string,
  body: { proposal_revision: number; answer: ChecklistAnswer; expected_revision?: number },
): Promise<{ item: ChecklistItem }> {
  return request('PUT', `${base(taskId)}/items/${encodeURIComponent(itemId)}/decision`, body);
}

export function unstageChecklistDecision(taskId: string, itemId: string): Promise<{ item: ChecklistItem; changed: boolean }> {
  return request('DELETE', `${base(taskId)}/items/${encodeURIComponent(itemId)}/decision`);
}

export function submitChecklistDecisions(taskId: string, itemIds: string[]): Promise<{ messages: DecisionMessage[]; skipped: DecisionSkip[] }> {
  return request('POST', `${base(taskId)}/decisions/submit`, { item_ids: itemIds });
}

export function revertChecklistDecisions(taskId: string, itemIds: string[]): Promise<{ reverted: string[]; skipped: DecisionSkip[] }> {
  return request('POST', `${base(taskId)}/decisions/revert`, { item_ids: itemIds });
}
