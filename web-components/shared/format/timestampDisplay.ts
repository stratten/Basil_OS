export type DateDisplayStyle = 'relative' | 'absolute'

/** How the calendar date is written. "system" defers to the viewer's locale; the others fix both component order and whether the month is a name or a number. */
export type DateFormatKind = 'system' | 'mdy_text' | 'dmy_text' | 'mdy_numeric' | 'dmy_numeric' | 'ymd_numeric'

/** How the time of day is written. "system" defers to the viewer's locale (and so to the macOS 12/24-hour setting). */
export type TimeFormatKind = 'system' | '12h' | '24h'

export interface DateDisplayPreferences {
  style: DateDisplayStyle
  dateFormat: DateFormatKind
  timeFormat: TimeFormatKind
}

export const DATE_FORMAT_KINDS: readonly DateFormatKind[] = ['system', 'mdy_text', 'dmy_text', 'mdy_numeric', 'dmy_numeric', 'ymd_numeric']
export const TIME_FORMAT_KINDS: readonly TimeFormatKind[] = ['system', '12h', '24h']

export const DEFAULT_DATE_DISPLAY_PREFERENCES: DateDisplayPreferences = {
  style: 'relative',
  dateFormat: 'system',
  timeFormat: 'system',
}

/** Reads the host's Date & Time preference value; anything other than "absolute" means relative, the default. */
export function normalizeDateDisplayStyle(style: string | undefined | null): DateDisplayStyle {
  return style === 'absolute' ? 'absolute' : 'relative'
}

export function normalizeDateFormatKind(value: string | undefined | null): DateFormatKind {
  return DATE_FORMAT_KINDS.find((kind) => kind === value) ?? DEFAULT_DATE_DISPLAY_PREFERENCES.dateFormat
}

export function normalizeTimeFormatKind(value: string | undefined | null): TimeFormatKind {
  return TIME_FORMAT_KINDS.find((kind) => kind === value) ?? DEFAULT_DATE_DISPLAY_PREFERENCES.timeFormat
}

/** Fills every missing or unrecognized field of a host payload with its default, so a host that predates a field keeps working. */
export function normalizeDateDisplayPreferences(
  raw: { style?: string | null; dateFormat?: string | null; timeFormat?: string | null } | undefined | null,
): DateDisplayPreferences {
  return {
    style: normalizeDateDisplayStyle(raw?.style),
    dateFormat: normalizeDateFormatKind(raw?.dateFormat),
    timeFormat: normalizeTimeFormatKind(raw?.timeFormat),
  }
}

/**
 * The pre-existing callers pass only the relative/absolute style. Those callers keep their previous look: "absolute" is the numeric year-month-day form with a 12-hour clock, and "relative" defers to the system for everything else.
 */
function preferencesFromArgument(argument: DateDisplayStyle | Partial<DateDisplayPreferences>): DateDisplayPreferences {
  if (typeof argument === 'string') {
    return argument === 'absolute'
      ? { style: 'absolute', dateFormat: 'ymd_numeric', timeFormat: '12h' }
      : { ...DEFAULT_DATE_DISPLAY_PREFERENCES }
  }
  return {
    style: argument.style ?? DEFAULT_DATE_DISPLAY_PREFERENCES.style,
    dateFormat: argument.dateFormat ?? DEFAULT_DATE_DISPLAY_PREFERENCES.dateFormat,
    timeFormat: argument.timeFormat ?? DEFAULT_DATE_DISPLAY_PREFERENCES.timeFormat,
  }
}

const EXPLICIT_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

export interface ParseTimestampOptions {
  /** Treat a timestamp that carries no offset as UTC instead of local time. The conversation store and the meeting analysis index write their timestamps that way. */
  offsetlessIsUtc?: boolean
}

/**
 * Parses the timestamp shapes the backend writes, with the same rules the native client used before it stopped formatting dates:
 *  - an explicit offset ("Z" or "+00:00") is an exact instant;
 *  - "YYYY-MM-DDTHH:mm[:ss[.fraction]]" with no offset is local wall-clock time (the backend writes `datetime.now().isoformat()`);
 *  - "YYYY-MM-DD" alone is local midnight;
 *  - "YYYY-MM-DD HH:mm:ss" with a space is SQLite's `CURRENT_TIMESTAMP`, which is UTC.
 * `offsetlessIsUtc` makes every offset-less shape UTC. Returns null for blank or unrecognized text.
 */
export function parseBackendTimestamp(value: string | null | undefined, options: ParseTimestampOptions = {}): Date | null {
  const text = value?.trim()
  if (!text) return null

  if (EXPLICIT_OFFSET.test(text)) {
    // WebKit and V8 differ on more than three fractional digits, so the fraction is cut to milliseconds before parsing.
    const date = new Date(text.replace(/(\.\d{3})\d+/, '$1'))
    return Number.isNaN(date.getTime()) ? null : date
  }

  const dateTime = LOCAL_DATE_TIME.exec(text)
  if (dateTime) {
    const [, year, month, day, hour, minute, second = '0', fraction = '0'] = dateTime
    const millisecond = Number(`0.${fraction}`.slice(0, 5)) * 1000
    const wallClock = [Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second), Math.floor(millisecond)] as const
    const isUtc = options.offsetlessIsUtc === true || (text.includes(' ') && !text.includes('T'))
    const date = isUtc ? new Date(Date.UTC(...wallClock)) : new Date(...wallClock)
    return Number.isNaN(date.getTime()) ? null : date
  }

  const dateOnly = DATE_ONLY.exec(text)
  if (dateOnly) {
    const [, year, month, day] = dateOnly
    const date = options.offsetlessIsUtc
      ? new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
      : new Date(Number(year), Number(month) - 1, Number(day))
    return Number.isNaN(date.getTime()) ? null : date
  }

  return null
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

const pad = (n: number) => String(n).padStart(2, '0')

/** Recent ICU releases put a narrow no-break space before AM/PM; a plain space keeps the output identical across engines and easy to assert on. */
function plainSpaces(text: string): string {
  return text.replace(/[\u202f\u00a0]/g, ' ')
}

function formatTime(date: Date, timeFormat: TimeFormatKind, includeSeconds = false): string {
  const clock = includeSeconds ? `${pad(date.getMinutes())}:${pad(date.getSeconds())}` : pad(date.getMinutes())
  if (timeFormat === '24h') return `${pad(date.getHours())}:${clock}`
  if (timeFormat === '12h') {
    const hours12 = date.getHours() % 12 || 12
    return `${hours12}:${clock} ${date.getHours() >= 12 ? 'PM' : 'AM'}`
  }
  return plainSpaces(
    date.toLocaleTimeString(undefined, includeSeconds ? { hour: 'numeric', minute: '2-digit', second: '2-digit' } : { hour: 'numeric', minute: '2-digit' }),
  )
}

function toDate(input: string | number | Date | undefined | null): Date | null {
  if (input === undefined || input === null || input === '') return null
  const date = input instanceof Date ? input : new Date(input)
  return Number.isNaN(date.getTime()) ? null : date
}

/** A time of day alone, in the chosen time format, for places that show only a clock time ("Next check at 3:45 PM"). Returns an empty string for missing or unparseable input. */
export function formatTimeOfDayForDisplay(
  input: string | number | Date | undefined | null,
  preferences: Partial<DateDisplayPreferences> = {},
  options: { includeSeconds?: boolean } = {},
): string {
  const date = toDate(input)
  if (!date) return ''
  return formatTime(date, preferences.timeFormat ?? DEFAULT_DATE_DISPLAY_PREFERENCES.timeFormat, options.includeSeconds)
}

/** A calendar date alone, with the year, in the chosen date format, for values that have no time of day (a To-Do's due date). Returns an empty string for missing or unparseable input. */
export function formatDateOnlyForDisplay(
  input: string | number | Date | undefined | null,
  preferences: Partial<DateDisplayPreferences> = {},
): string {
  const date = toDate(input)
  if (!date) return ''
  return formatCalendarDate(date, preferences.dateFormat ?? DEFAULT_DATE_DISPLAY_PREFERENCES.dateFormat, true)
}

function shortMonthName(date: Date): string {
  return date.toLocaleDateString(undefined, { month: 'short' })
}

/** `includeYear` is false only for a relative timestamp that falls in the current year; numeric formats always keep the year because a bare "12/08" cannot be read unambiguously. */
function formatCalendarDate(date: Date, dateFormat: DateFormatKind, includeYear: boolean): string {
  const year = date.getFullYear()
  const month = date.getMonth() + 1
  const day = date.getDate()
  switch (dateFormat) {
    case 'mdy_text':
      return includeYear ? `${shortMonthName(date)} ${day}, ${year}` : `${shortMonthName(date)} ${day}`
    case 'dmy_text':
      return includeYear ? `${day} ${shortMonthName(date)} ${year}` : `${day} ${shortMonthName(date)}`
    case 'mdy_numeric':
      return `${pad(month)}/${pad(day)}/${year}`
    case 'dmy_numeric':
      return `${pad(day)}/${pad(month)}/${year}`
    case 'ymd_numeric':
      return `${year}-${pad(month)}-${pad(day)}`
    case 'system':
    default:
      return plainSpaces(
        includeYear
          ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
          : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      )
  }
}

/** Numeric dates read as one token, so a space joins them to the time; a date with a month name takes a comma. */
function dateTimeJoiner(dateFormat: DateFormatKind): string {
  return dateFormat.endsWith('_numeric') ? ' ' : ', '
}

/**
 * Format a timestamp for history display in the viewer's local time zone.
 *  - relative: "Today, 10:45 AM" / "Yesterday, 10:45 AM" / "Monday, 10:45 AM" (within the past week), then the chosen date format, without the year when it is the current year.
 *  - absolute: the chosen date format with the year, then the time.
 * The second argument is either a full set of preferences or, for older callers, only the relative/absolute style.
 */
export function formatTimestampForDisplay(
  input: string | number | Date | undefined | null,
  preferencesOrStyle: DateDisplayStyle | Partial<DateDisplayPreferences>,
  now: Date = new Date(),
): string {
  if (input === undefined || input === null || input === '') return ''
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) {
    return typeof input === 'string' ? input : ''
  }

  const { style, dateFormat, timeFormat } = preferencesFromArgument(preferencesOrStyle)
  const timeText = formatTime(date, timeFormat)

  if (style === 'absolute') {
    return `${formatCalendarDate(date, dateFormat, true)}${dateTimeJoiner(dateFormat)}${timeText}`
  }

  const dayDiff = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000)
  if (dayDiff === 0) return `Today, ${timeText}`
  if (dayDiff === 1) return `Yesterday, ${timeText}`
  if (dayDiff > 1 && dayDiff < 7) {
    return `${date.toLocaleDateString(undefined, { weekday: 'long' })}, ${timeText}`
  }
  const includeYear = date.getFullYear() !== now.getFullYear()
  return `${formatCalendarDate(date, dateFormat, includeYear)}${dateTimeJoiner(dateFormat)}${timeText}`
}

/**
 * For a timestamp exactly as the backend wrote it: reads it with `parseBackendTimestamp` (so a space-separated SQLite value is UTC and an offset-less `T` value is local), then formats it with `formatTimestampForDisplay`.
 * Text that cannot be read as a date is returned unchanged so nothing is silently dropped, and blank input gives an empty string.
 */
export function formatBackendTimestampForDisplay(
  value: string | null | undefined,
  preferencesOrStyle: DateDisplayStyle | Partial<DateDisplayPreferences>,
  options: ParseTimestampOptions & { now?: Date } = {},
): string {
  const text = value?.trim()
  if (!text) return ''
  const date = parseBackendTimestamp(text, options)
  return date ? formatTimestampForDisplay(date, preferencesOrStyle, options.now) : text
}
