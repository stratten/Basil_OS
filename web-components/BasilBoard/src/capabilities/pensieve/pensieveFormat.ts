import type { GraphViewNodeLink } from './pensieveApi';

const ENTITY_TYPE_LABELS: Record<string, string> = {
  agent_task: 'Agent task',
  checklist_item: 'Checklist item',
  todo: 'To-do',
  meeting: 'Meeting',
  conversation: 'Conversation',
  contact: 'Contact',
  external_record: 'External link',
};

const WORK_STATE_LABELS: Record<string, string> = {
  open: 'Open',
  in_progress: 'In progress',
  waiting_user: 'Waiting on you',
  waiting_external: 'Waiting on others',
  done: 'Done',
  canceled: 'Canceled',
  archived: 'Archived',
  untracked: 'Untracked',
};

const EDGE_TYPE_LABELS: Record<string, string> = {
  belongs_to: 'Belongs to',
  touches: 'Touches',
  derived_from: 'From',
  relates_to: 'Related to',
  annotates: 'Note on',
  blocks: 'Blocks',
  duplicates: 'Duplicates',
  supersedes: 'Supersedes',
  handoff_proposed: 'Handoff',
  mentions: 'Mentions',
};

export function formatEntityType(value: string): string {
  return (
    ENTITY_TYPE_LABELS[value] ??
    value
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (char) => char.toUpperCase())
  );
}

export function formatAttributeCellValue(rawVal: unknown): string {
  if (rawVal === null || rawVal === undefined || rawVal === '') {
    return '—';
  }
  if (typeof rawVal === 'boolean') {
    return rawVal ? 'Yes' : 'No';
  }
  if (Array.isArray(rawVal)) {
    return rawVal.length === 0 ? '—' : rawVal.map((item) => String(item)).join(', ');
  }
  if (typeof rawVal === 'string') {
    const trimmed = rawVal.trim();
    if (!trimmed || trimmed === '[]' || trimmed === '{}') {
      return '—';
    }
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.length === 0 ? '—' : parsed.map((item) => String(item)).join(', ');
        }
      } catch {
        // Fall through to raw string.
      }
    }
    return rawVal;
  }
  if (typeof rawVal === 'object') {
    return Object.keys(rawVal as Record<string, unknown>).length === 0 ? '—' : JSON.stringify(rawVal);
  }
  return String(rawVal);
}

export function formatWorkState(value: string | null): string {
  if (!value) return 'Untracked';
  return WORK_STATE_LABELS[value] ?? value.replace(/_/g, ' ');
}

export function formatEdgeType(value: string): string {
  return EDGE_TYPE_LABELS[value] ?? value.replace(/_/g, ' ');
}

export function formatGroupLabel(groupId: string, rawLabel: string): string {
  if (WORK_STATE_LABELS[groupId]) return WORK_STATE_LABELS[groupId];
  if (ENTITY_TYPE_LABELS[groupId]) return `${ENTITY_TYPE_LABELS[groupId]}s`;
  return rawLabel;
}

export function dedupeLinks(links: GraphViewNodeLink[] | undefined): GraphViewNodeLink[] {
  if (!links || links.length === 0) return [];
  const seen = new Set<string>();
  const out: GraphViewNodeLink[] = [];
  for (const link of links) {
    const key = `${link.entity_id}:${link.edge_type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(link);
  }
  return out;
}
