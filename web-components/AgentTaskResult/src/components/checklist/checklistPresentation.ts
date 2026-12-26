import { parseBackendTimestamp } from '@shared/format/timestampDisplay';
import type { ChecklistItem, ChecklistRef, ChecklistStatus } from '../../services/checklistApi';
import type { ChecklistLiveCounts } from '../../store/checklistStore';

export const CHECKLIST_STATUS_LABEL: Record<ChecklistStatus, string> = {
  pending: 'To do',
  in_progress: 'In progress',
  waiting_external: 'Waiting on someone else',
  waiting_user: 'Needs your input',
  done: 'Done',
  dropped: 'Dropped',
};

export const CHECKLIST_STATUS_OPTIONS: ChecklistStatus[] = ['pending', 'in_progress', 'waiting_user', 'waiting_external', 'done', 'dropped'];

// What the reader most needs first: what is waiting on them, then what is moving, then what has not started, then what waits on others.
const OPEN_RANK: Record<ChecklistStatus, number> = {
  waiting_user: 0,
  in_progress: 1,
  pending: 2,
  waiting_external: 3,
  done: 4,
  dropped: 5,
};

/** The longest step text the checklist stores. It matches the backend limit, so typed text is never silently cut. */
export const CHECKLIST_TITLE_MAX_CHARS = 500;

/** The most rows the Run overview shows before "Show all". */
export const OVERVIEW_ROW_LIMIT = 5;

export type ChecklistPillTone = 'attention' | 'complete' | 'neutral';

export function isOpenStatus(status: ChecklistStatus): boolean {
  return status !== 'done' && status !== 'dropped';
}

/** True for an item Basil closed on judgment, which the reader can confirm or reopen. */
export function isInferredDone(item: Pick<ChecklistItem, 'status' | 'done_basis'>): boolean {
  return item.status === 'done' && item.done_basis === 'inferred';
}

/** Items in reading order: open ones by priority, then done, then dropped; the list's own order breaks ties. Archived items are left out. */
export function prioritizeChecklistItems(items: readonly ChecklistItem[]): ChecklistItem[] {
  return items
    .filter(item => !item.archived_at)
    .sort((left, right) => OPEN_RANK[left.status] - OPEN_RANK[right.status] || left.sort_order - right.sort_order || left.created_at.localeCompare(right.created_at));
}

/** What the checklist list can be ordered by. `default` is the reading order of `prioritizeChecklistItems`, which the reader's own choice replaces only when they pick another column. */
export type ChecklistSortColumn = 'default' | 'created_at' | 'updated_at' | 'title';
export type ChecklistSortDirection = 'asc' | 'desc';
export interface ChecklistSort {
  column: ChecklistSortColumn;
  direction: ChecklistSortDirection;
}

export const CHECKLIST_SORT_COLUMN_LABEL: Record<ChecklistSortColumn, string> = {
  default: 'Basil\'s order',
  created_at: 'Date created',
  updated_at: 'Last updated',
  title: 'Title',
};

/** The direction a column starts in when picked: the newest first for dates, A to Z for titles. The reader can flip it. */
export const CHECKLIST_SORT_DEFAULT_DIRECTION: Record<ChecklistSortColumn, ChecklistSortDirection> = {
  default: 'asc',
  created_at: 'desc',
  updated_at: 'desc',
  title: 'asc',
};

export const DEFAULT_CHECKLIST_SORT: ChecklistSort = { column: 'default', direction: 'asc' };

function timestampValue(value: string): number {
  return parseBackendTimestamp(value)?.getTime() ?? Number.NEGATIVE_INFINITY;
}

/** The items in the reader's chosen order. `default` returns them as given, which is already the reading order. A tie falls back to the list's own order, so equal dates and equal titles never shuffle between renders. */
export function sortChecklistItems(items: readonly ChecklistItem[], sort: ChecklistSort): ChecklistItem[] {
  if (sort.column === 'default') return [...items];
  const sign = sort.direction === 'asc' ? 1 : -1;
  const compare = (left: ChecklistItem, right: ChecklistItem): number => {
    if (sort.column === 'title') return left.title.localeCompare(right.title, undefined, { sensitivity: 'base', numeric: true });
    const field = sort.column === 'updated_at' ? 'updated_at' : 'created_at';
    return timestampValue(left[field]) - timestampValue(right[field]);
  };
  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => sign * compare(left.item, right.item) || left.index - right.index)
    .map(entry => entry.item);
}

/** The label of the direction button for a column: dates read newest or oldest first and titles read A to Z. */
export function checklistSortDirectionLabel(column: ChecklistSortColumn, direction: ChecklistSortDirection): string {
  if (column === 'title') return direction === 'asc' ? 'A to Z' : 'Z to A';
  return direction === 'desc' ? 'Newest first' : 'Oldest first';
}

const AGE_MINUTE = 60;
const AGE_HOUR = 3600;
const AGE_DAY = 86400;

/** How long ago a backend timestamp was, in the words the Constellation inspector uses, or null for a time that cannot be read or is in the future. */
export function checklistAge(value: string | null | undefined, now: number = Date.now()): string | null {
  const then = parseBackendTimestamp(value)?.getTime();
  if (then === undefined) return null;
  const seconds = Math.round((now - then) / 1000);
  if (seconds < 0) return null;
  if (seconds < AGE_MINUTE) return 'just now';
  if (seconds < AGE_HOUR) return `${Math.floor(seconds / AGE_MINUTE)} min ago`;
  if (seconds < AGE_DAY) return `${Math.floor(seconds / AGE_HOUR)} hr ago`;
  const days = Math.floor(seconds / AGE_DAY);
  if (days < 60) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  if (days < 730) return `${Math.floor(days / 30)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}

export function checklistCounterText(counts: Pick<ChecklistLiveCounts, 'done' | 'total'>): string {
  return `${counts.done}/${counts.total}`;
}

export function checklistCounterLabel(counts: ChecklistLiveCounts): string {
  const base = `Checklist, ${counts.done} of ${counts.total} done`;
  const decisions = counts.decisionsOpen > 0 ? `, ${counts.decisionsOpen} decision${counts.decisionsOpen === 1 ? '' : 's'} to make` : '';
  if (counts.waitingUser > 0) return `${base}, ${counts.waitingUser} need${counts.waitingUser === 1 ? 's' : ''} your input${decisions}`;
  if (decisions) return `${base}${decisions}`;
  return counts.closed ? `${base}, tracking stopped` : base;
}

export function checklistPillTone(counts: ChecklistLiveCounts): ChecklistPillTone {
  if (counts.waitingUser > 0 || counts.decisionsOpen > 0) return 'attention';
  if (counts.total > 0 && counts.done === counts.total) return 'complete';
  return 'neutral';
}

export function checklistItemAriaLabel(item: ChecklistItem): string {
  const waiting = item.status === 'waiting_user' || item.status === 'waiting_external';
  const waitingOn = waiting && item.waiting_on ? `: ${item.waiting_on}` : '';
  const required = item.required ? ', required' : '';
  const inferred = isInferredDone(item) ? ', marked done by Basil from what it could see' : '';
  return `${item.title}, ${CHECKLIST_STATUS_LABEL[item.status].toLowerCase()}${waitingOn}${required}${inferred}`;
}

export function checklistRefLabel(ref: ChecklistRef): string {
  return ref.label || ref.external_id;
}

export function checklistRefSystem(ref: ChecklistRef): string {
  return [ref.source_system, ref.ref_kind].filter(Boolean).join(' ').replace(/_/g, ' ');
}

/** Only http and https references become links; anything else (a file path, a custom scheme) is shown as text. */
export function safeChecklistRefUrl(ref: ChecklistRef): string | null {
  if (!ref.open_url) return null;
  try {
    const url = new URL(ref.open_url);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

const EVENT_VERB: Record<string, string> = {
  added: 'Added',
  status: 'Changed status',
  edited: 'Edited',
  note: 'Noted',
  archived: 'Archived',
  restored: 'Restored',
  carried: 'Carried over',
  todo_offered: 'Offered as a To-Do',
  ref_added: 'Linked',
  proposal: 'Basil proposed a decision',
  replaced: 'Basil replaced its proposal',
  staged: 'You staged an answer',
  unstaged: 'You removed a staged answer',
  submitted: 'You sent your decision',
  reverted: 'Your decision went back to staged',
};

const STATUS_WORD = /\b(pending|in_progress|waiting_external|waiting_user|done|dropped)\b/g;

/** A status change is logged with the raw status names ("pending to done"); show them as the labels the reader sees. */
function readableEventText(kind: string, text: string): string {
  if (kind !== 'status') return text;
  return text.replace(STATUS_WORD, word => CHECKLIST_STATUS_LABEL[word as ChecklistStatus].toLowerCase());
}

export function checklistEventSummary(kind: string, text: string): string {
  const verb = EVENT_VERB[kind] ?? kind.replace(/_/g, ' ');
  const detail = readableEventText(kind, text);
  return detail ? `${verb}: ${detail}` : verb;
}

export function checklistActorLabel(actor: string): string {
  if (actor === 'user') return 'You';
  if (actor === 'agent') return 'Basil';
  return actor || 'Basil';
}
