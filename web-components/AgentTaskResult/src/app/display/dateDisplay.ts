// The formatter, the preference types, and the host-driven store all live in shared, so every web view (the agent task window, Settings, the Board, meetings) writes dates the same way and learns about a change the same way.
export { formatTimestampForDisplay, formatTimeOfDayForDisplay, formatDateOnlyForDisplay } from '@shared/format/timestampDisplay';
export type { DateDisplayPreferences, DateDisplayStyle } from '@shared/format/timestampDisplay';
export { useDateDisplayPreferences } from '@shared/format/dateDisplayStore';
