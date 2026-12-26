import { DEFAULT_DATE_DISPLAY_PREFERENCES, formatDateOnlyForDisplay, formatTimestampForDisplay, type DateDisplayPreferences } from '../format/timestampDisplay';
import type { EntityDetailField } from './entityDetailsApi';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago a time was, in words. Times in the future return null so a due date is not described as old. */
export function relativeAge(iso: string, now: number = Date.now()): string | null {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  const seconds = Math.round((now - then) / 1000);
  if (seconds < 0) return null;
  if (seconds < MINUTE) return 'just now';
  if (seconds < HOUR) return `${Math.floor(seconds / MINUTE)} min ago`;
  if (seconds < DAY) return `${Math.floor(seconds / HOUR)} hr ago`;
  const days = Math.floor(seconds / DAY);
  if (days < 60) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  if (days < 730) return `${Math.floor(days / 30)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}

/** The text for one detail value and, for a past time, how long ago it was. A time is written in the viewer's Settings > Date & Time format, always with the date and year, because the age is shown beside it. */
export function formatDetailValue(
  field: Pick<EntityDetailField, 'kind' | 'value'>,
  now: number = Date.now(),
  dateDisplay: DateDisplayPreferences = DEFAULT_DATE_DISPLAY_PREFERENCES,
): { text: string; age: string | null } {
  if (field.kind === 'datetime' && typeof field.value === 'string') {
    const parsed = new Date(field.value);
    if (Number.isNaN(parsed.getTime())) return { text: field.value, age: null };
    return {
      text: formatTimestampForDisplay(parsed, { ...dateDisplay, style: 'absolute' }),
      age: relativeAge(field.value, now),
    };
  }
  if (field.kind === 'date' && typeof field.value === 'string') {
    // A calendar day, never an instant: read the year, month, and day and build a local date so the day does not shift with the time zone.
    const [year, month, day] = field.value.slice(0, 10).split('-').map(Number);
    if (!year || !month || !day) return { text: field.value, age: null };
    return { text: formatDateOnlyForDisplay(new Date(year, month - 1, day), dateDisplay), age: null };
  }
  if (field.kind === 'boolean') return { text: field.value ? 'Yes' : 'No', age: null };
  return { text: String(field.value), age: null };
}
