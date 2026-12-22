import { getDateDisplayPreferences } from '@shared/format/dateDisplayStore';
import { formatTimeOfDayForDisplay, formatTimestampForDisplay } from '@shared/format/timestampDisplay';
import { formatCountdown } from '@shared/format/useCountdown';

/** A scheduled follow-up shows a live countdown only when it is this close; farther out, the clock time reads better. Matches the task's own waiting notice. */
export const FOLLOW_UP_COUNTDOWN_WINDOW_SECONDS = 15 * 60;

/** Epoch milliseconds of a follow-up's due time, or null when there is none or it cannot be read. */
export function followUpDueMs(dueAt: string | null | undefined): number | null {
  if (!dueAt) return null;
  const parsed = new Date(dueAt).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}

function isSameLocalDay(left: Date, right: Date): boolean {
  return left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth() && left.getDate() === right.getDate();
}

/** The short text beside the clock on a map node: a live countdown when the check is close, the local clock time when it is farther out, and "now" once it is due. */
export function followUpBadgeText(dueMs: number, nowMs: number = Date.now()): string {
  const remainingSeconds = Math.ceil((dueMs - nowMs) / 1000);
  if (remainingSeconds <= 0) return 'now';
  if (remainingSeconds <= FOLLOW_UP_COUNTDOWN_WINDOW_SECONDS) return formatCountdown(remainingSeconds);
  const due = new Date(dueMs);
  const now = new Date(nowMs);
  const preferences = getDateDisplayPreferences();
  return isSameLocalDay(due, now)
    ? formatTimeOfDayForDisplay(due, preferences)
    : formatTimestampForDisplay(due, { ...preferences, style: 'absolute' }, now);
}

/** The sentence for the inspector and the node's accessible description, such as "Checking again in 4:30". */
export function followUpSentence(dueMs: number, nowMs: number = Date.now()): string {
  const text = followUpBadgeText(dueMs, nowMs);
  if (text === 'now') return 'Checking again now';
  return Math.ceil((dueMs - nowMs) / 1000) <= FOLLOW_UP_COUNTDOWN_WINDOW_SECONDS ? `Checking again in ${text}` : `Checking again at ${text}`;
}
