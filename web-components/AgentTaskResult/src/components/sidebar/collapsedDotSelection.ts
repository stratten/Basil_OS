import type { AgentTaskRowProps } from './AgentTaskRow';
import { isActiveStatus } from './sidebarItemBuilders';

/** How far back a finished task's last activity may be for the collapsed sidebar to still show it. */
export const COLLAPSED_DOT_WINDOW_MS = 24 * 60 * 60 * 1000;

type DotItem = Pick<AgentTaskRowProps, 'status' | 'timestamp' | 'hasUnreadResult' | 'needsApproval' | 'isSelected'>;

/** A task earns a dot while it is running or waiting, while it has something the reader has not seen, and for a day after its last activity. A task whose time cannot be read is shown rather than dropped, since hiding a task the reader may be waiting on is worse than showing an old one. */
export function showsCollapsedDot(item: DotItem, nowMs: number): boolean {
  if (isActiveStatus(item.status) || item.needsApproval || item.hasUnreadResult || item.isSelected) return true;
  if (!item.timestamp) return true;
  const activityMs = new Date(item.timestamp).getTime();
  if (!Number.isFinite(activityMs)) return true;
  return nowMs - activityMs <= COLLAPSED_DOT_WINDOW_MS;
}

/** The tasks that get a dot, in the order the list already has them: running and waiting tasks first, then the most recent. */
export function collapsedDotItems<T extends DotItem>(items: readonly T[], nowMs: number): T[] {
  return items.filter(item => showsCollapsedDot(item, nowMs));
}

type LabelItem = Pick<AgentTaskRowProps, 'status' | 'resultSeverity' | 'attentionPreview' | 'hasUnreadResult' | 'isSelected'> & { waitingToCheck?: boolean };

/** What the dot's color and shape mean, in words, for its tooltip and its accessible name. */
export function collapsedDotStatusLabel(item: LabelItem): string {
  if (item.attentionPreview && !item.isSelected) return item.attentionPreview;
  switch (item.status) {
    case 'awaitingInput':
      return 'Your turn';
    case 'paused':
      return 'Paused';
    case 'processing':
    case 'routing':
    case 'capturing':
      return 'Running';
    case 'canceled':
      return 'Canceled';
    case 'failed':
      return 'Failed';
    default:
      break;
  }
  if (item.waitingToCheck) return 'Waiting to check again';
  if (item.resultSeverity === 'warning') return 'Finished with warnings';
  if (item.resultSeverity === 'error') return 'Failed';
  return 'Finished';
}

/** The text a dot is named by: the task's title, what state it is in, and whether there is anything new in it. */
export function collapsedDotLabel(title: string, item: LabelItem): string {
  const unread = item.hasUnreadResult && !item.isSelected ? ', new activity' : '';
  return `${title}. ${collapsedDotStatusLabel(item)}${unread}`;
}
