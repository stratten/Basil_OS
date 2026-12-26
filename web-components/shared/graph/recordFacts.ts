import type { EntityDetailField } from './entityDetailsApi';

/** The labels the backend catalog `_SOURCE_FIELDS["agent_checklist_items"]` produces, in its order. A Python test and a TypeScript test assert the same literal list, so the modal and the Pensieve inspector cannot drift apart. */
export const CHECKLIST_FACT_LABELS = ['Created', 'Last updated', 'Status', 'Required', 'Waiting on', 'Recheck at', 'Added by', 'How it was finished', 'Archived'] as const;

/** The labels of `_SOURCE_FIELDS["todo_items"]`, in its order. */
export const TODO_FACT_LABELS = ['Created', 'Last updated', 'Completed', 'Due', 'Status', 'Priority', 'Responsibility'] as const;

/** The words each record's own screen uses for a stored value. The backend table `FACT_VALUE_LABELS` holds the same words, and a Python test and a TypeScript test assert the same literal values. */
export const CHECKLIST_STATUS_FACT_LABELS: Record<string, string> = {
  pending: 'To do',
  in_progress: 'In progress',
  waiting_user: 'Needs your input',
  waiting_external: 'Waiting on someone else',
  done: 'Done',
  dropped: 'Dropped',
};
export const CHECKLIST_ORIGIN_FACT_LABELS: Record<string, string> = { agent: 'Basil', user: 'You', carried: 'Carried' };
export const CHECKLIST_DONE_BASIS_FACT_LABELS: Record<string, string> = { inferred: 'Marked done by Basil from what it could see' };
export const TODO_STATUS_FACT_LABELS: Record<string, string> = {
  candidate: 'Candidate',
  open: 'Open',
  in_progress: 'In progress',
  ready_for_review: 'Ready for review',
  completed: 'Completed',
  dismissed: 'Dismissed',
  canceled: 'Canceled',
};
export const TODO_PRIORITY_FACT_LABELS: Record<string, string> = { low: 'Low', normal: 'Normal', high: 'High' };
export const TODO_RESPONSIBILITY_FACT_LABELS: Record<string, string> = { user: 'You', agent: 'Agent', shared: 'Shared', unspecified: 'Unspecified' };

/** A stored machine word as display text: the record screen's own wording when it has one, otherwise the word with spaces and a capital first letter, never raw. */
export function factWordLabel(labels: Record<string, string>, value: string, keepUnknownAsTyped = false): string {
  if (!value) return value;
  if (Object.prototype.hasOwnProperty.call(labels, value)) return labels[value] as string;
  if (keepUnknownAsTyped) return value;
  const spaced = value.trim().replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

interface ChecklistFactsSource {
  created_at: string | null;
  updated_at: string | null;
  status: string;
  required: boolean;
  waiting_on: string;
  recheck_at: string | null;
  origin: string;
  done_basis: string;
  archived_at: string | null;
}

interface TodoFactsSource {
  created_at: string;
  updated_at: string;
  completed_at?: string | null;
  due_at?: string | null;
  status: string;
  priority: string;
  responsibility: string;
}

/** Values are written exactly as the backend catalog writes them, so the modal and the inspector show the same text. */
function push(fields: EntityDetailField[], key: string, label: string, kind: EntityDetailField['kind'], value: unknown): void {
  if (value === null || value === undefined || value === '') return;
  fields.push({ key, label, kind, value: kind === 'boolean' ? Boolean(value) : (value as string) });
}

export function checklistFacts(item: ChecklistFactsSource): EntityDetailField[] {
  const fields: EntityDetailField[] = [];
  push(fields, 'created_at', 'Created', 'datetime', item.created_at);
  push(fields, 'updated_at', 'Last updated', 'datetime', item.updated_at);
  push(fields, 'status', 'Status', 'text', factWordLabel(CHECKLIST_STATUS_FACT_LABELS, item.status));
  push(fields, 'required', 'Required', 'boolean', item.required);
  push(fields, 'waiting_on', 'Waiting on', 'text', item.waiting_on);
  push(fields, 'recheck_at', 'Recheck at', 'datetime', item.recheck_at);
  push(fields, 'origin', 'Added by', 'text', factWordLabel(CHECKLIST_ORIGIN_FACT_LABELS, item.origin));
  push(fields, 'done_basis', 'How it was finished', 'text', factWordLabel(CHECKLIST_DONE_BASIS_FACT_LABELS, item.done_basis, true));
  push(fields, 'archived_at', 'Archived', 'datetime', item.archived_at);
  return fields;
}

export function todoFacts(item: TodoFactsSource): EntityDetailField[] {
  const fields: EntityDetailField[] = [];
  push(fields, 'created_at', 'Created', 'datetime', item.created_at);
  push(fields, 'updated_at', 'Last updated', 'datetime', item.updated_at);
  push(fields, 'completed_at', 'Completed', 'date', item.completed_at?.slice(0, 10));
  push(fields, 'due_at', 'Due', 'date', item.due_at?.slice(0, 10));
  push(fields, 'status', 'Status', 'text', factWordLabel(TODO_STATUS_FACT_LABELS, item.status));
  push(fields, 'priority', 'Priority', 'text', factWordLabel(TODO_PRIORITY_FACT_LABELS, item.priority));
  push(fields, 'responsibility', 'Responsibility', 'text', factWordLabel(TODO_RESPONSIBILITY_FACT_LABELS, item.responsibility));
  return fields;
}
