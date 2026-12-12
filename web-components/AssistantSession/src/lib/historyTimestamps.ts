import { getDateDisplayPreferences } from '@shared/format/dateDisplayStore';
import {
  formatBackendTimestampForDisplay,
  formatTimeOfDayForDisplay,
  parseBackendTimestamp,
  type DateDisplayPreferences,
} from '@shared/format/timestampDisplay';

// The history store writes its timestamps in UTC, and older rows leave off the UTC designator.
const HISTORY_TIMESTAMP_OPTIONS = { offsetlessIsUtc: true } as const;

/** A history row's time in the user's chosen date and time format. Components pass the value from `useDateDisplayPreferences` so the text follows a change without a reload. */
export function formatSidebarTimestamp(iso: string, preferences: DateDisplayPreferences = getDateDisplayPreferences()): string {
  return formatBackendTimestampForDisplay(iso, preferences, HISTORY_TIMESTAMP_OPTIONS);
}

/** The detail header's time: always the full date and time, written in the user's chosen formats. */
export function formatDetailTimestamp(iso: string, preferences: DateDisplayPreferences = getDateDisplayPreferences()): string {
  return formatBackendTimestampForDisplay(iso, { ...preferences, style: 'absolute' }, HISTORY_TIMESTAMP_OPTIONS);
}

/** The clock time of one refinement, in the user's chosen time format. */
export function formatRefinementTime(iso: string, preferences: DateDisplayPreferences = getDateDisplayPreferences()): string {
  const date = parseBackendTimestamp(iso, HISTORY_TIMESTAMP_OPTIONS);
  return date ? formatTimeOfDayForDisplay(date, preferences) : iso;
}
