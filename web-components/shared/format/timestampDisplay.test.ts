import { describe, expect, it } from 'vitest'
import {
  type DateFormatKind,
  DEFAULT_DATE_DISPLAY_PREFERENCES,
  formatBackendTimestampForDisplay,
  formatDateOnlyForDisplay,
  formatTimeOfDayForDisplay,
  formatTimestampForDisplay,
  normalizeDateDisplayPreferences,
  parseBackendTimestamp,
} from './timestampDisplay'

// Local-time constructors keep these assertions independent of the machine's time zone.
const NOW = new Date(2026, 11, 8, 17, 40)
const TODAY_MORNING = new Date(2026, 11, 8, 9, 5)
const YESTERDAY_AFTERNOON = new Date(2026, 11, 7, 15, 30)
const THREE_DAYS_AGO = new Date(2026, 11, 5, 8, 0)
const EARLIER_THIS_YEAR = new Date(2026, 5, 28, 10, 45)
const PRIOR_YEAR = new Date(2025, 2, 4, 23, 59)

function absolute(dateFormat: DateFormatKind, timeFormat: '12h' | '24h' = '12h') {
  return formatTimestampForDisplay(EARLIER_THIS_YEAR, { style: 'absolute', dateFormat, timeFormat }, NOW)
}

describe('formatTimestampForDisplay absolute', () => {
  it('writes every date format with the year', () => {
    expect(absolute('ymd_numeric')).toBe('2026-06-28 10:45 AM')
    expect(absolute('mdy_numeric')).toBe('06/28/2026 10:45 AM')
    expect(absolute('dmy_numeric')).toBe('28/06/2026 10:45 AM')
    expect(absolute('mdy_text')).toMatch(/^[A-Za-z]+\.? 28, 2026, 10:45 AM$/)
    expect(absolute('dmy_text')).toMatch(/^28 [A-Za-z]+\.? 2026, 10:45 AM$/)
  })

  it('writes a 24-hour clock with a leading zero', () => {
    expect(formatTimestampForDisplay(TODAY_MORNING, { style: 'absolute', dateFormat: 'ymd_numeric', timeFormat: '24h' }, NOW)).toBe('2026-12-08 09:05')
    expect(formatTimestampForDisplay(PRIOR_YEAR, { style: 'absolute', dateFormat: 'ymd_numeric', timeFormat: '24h' }, NOW)).toBe('2025-03-04 23:59')
  })

  it('keeps the earlier look for callers that pass only the style', () => {
    expect(formatTimestampForDisplay(EARLIER_THIS_YEAR, 'absolute', NOW)).toBe('2026-06-28 10:45 AM')
  })
})

describe('formatTimestampForDisplay relative', () => {
  const relative = (date: Date, extra: object = {}) =>
    formatTimestampForDisplay(date, { style: 'relative', timeFormat: '12h', ...extra }, NOW)

  it('names today, yesterday, and the weekday within the past week', () => {
    expect(relative(TODAY_MORNING)).toBe('Today, 9:05 AM')
    expect(relative(YESTERDAY_AFTERNOON)).toBe('Yesterday, 3:30 PM')
    expect(relative(THREE_DAYS_AGO)).toMatch(/^[A-Za-z]+, 8:00 AM$/)
  })

  it('drops the year for older dates in the current year when the month is a name', () => {
    expect(relative(EARLIER_THIS_YEAR, { dateFormat: 'mdy_text' })).toMatch(/^[A-Za-z]+\.? 28, 10:45 AM$/)
    expect(relative(EARLIER_THIS_YEAR, { dateFormat: 'dmy_text' })).toMatch(/^28 [A-Za-z]+\.?, 10:45 AM$/)
  })

  it('keeps the year when the date is in an earlier year', () => {
    expect(relative(PRIOR_YEAR, { dateFormat: 'mdy_text' })).toMatch(/^[A-Za-z]+\.? 4, 2025, 11:59 PM$/)
  })

  it('always keeps the year for numeric formats, because a bare day and month is ambiguous', () => {
    expect(relative(EARLIER_THIS_YEAR, { dateFormat: 'dmy_numeric' })).toBe('28/06/2026 10:45 AM')
    expect(relative(EARLIER_THIS_YEAR, { dateFormat: 'ymd_numeric' })).toBe('2026-06-28 10:45 AM')
  })

  it('uses the same 24-hour clock for relative and absolute output', () => {
    expect(relative(TODAY_MORNING, { timeFormat: '24h' })).toBe('Today, 09:05')
  })
})

describe('formatTimestampForDisplay input handling', () => {
  it('returns an empty string for missing input', () => {
    expect(formatTimestampForDisplay(undefined, 'relative', NOW)).toBe('')
    expect(formatTimestampForDisplay(null, 'relative', NOW)).toBe('')
    expect(formatTimestampForDisplay('', 'relative', NOW)).toBe('')
  })

  it('returns an unparseable string unchanged and an unparseable number as empty', () => {
    expect(formatTimestampForDisplay('not a date', 'absolute', NOW)).toBe('not a date')
    expect(formatTimestampForDisplay(Number.NaN, 'absolute', NOW)).toBe('')
  })
})

describe('parseBackendTimestamp', () => {
  it('reads an explicit offset as an exact instant', () => {
    expect(parseBackendTimestamp('2026-01-23T10:17:41Z')?.toISOString()).toBe('2026-01-23T10:17:41.000Z')
    expect(parseBackendTimestamp('2026-01-23T10:17:41+02:00')?.toISOString()).toBe('2026-01-23T08:17:41.000Z')
    expect(parseBackendTimestamp('2026-01-23T10:17:41.213599Z')?.toISOString()).toBe('2026-01-23T10:17:41.213Z')
  })

  it('reads a T-separated timestamp with no offset as local wall-clock time', () => {
    const parsed = parseBackendTimestamp('2026-01-23T10:17:41.213599')
    expect(parsed).not.toBeNull()
    expect([parsed!.getFullYear(), parsed!.getMonth(), parsed!.getDate(), parsed!.getHours(), parsed!.getMinutes(), parsed!.getSeconds()]).toEqual([2026, 0, 23, 10, 17, 41])
  })

  it('reads a date alone as local midnight', () => {
    const parsed = parseBackendTimestamp('2026-01-23')
    expect([parsed!.getFullYear(), parsed!.getMonth(), parsed!.getDate(), parsed!.getHours()]).toEqual([2026, 0, 23, 0])
  })

  it('reads a space-separated SQLite timestamp as UTC', () => {
    expect(parseBackendTimestamp('2026-06-29 14:45:00')?.toISOString()).toBe('2026-06-29T14:45:00.000Z')
  })

  it('reads every offset-less shape as UTC when asked', () => {
    expect(parseBackendTimestamp('2026-01-23T10:17:41', { offsetlessIsUtc: true })?.toISOString()).toBe('2026-01-23T10:17:41.000Z')
    expect(parseBackendTimestamp('2026-01-23', { offsetlessIsUtc: true })?.toISOString()).toBe('2026-01-23T00:00:00.000Z')
  })

  it('returns null for blank or unrecognized text', () => {
    expect(parseBackendTimestamp('')).toBeNull()
    expect(parseBackendTimestamp('   ')).toBeNull()
    expect(parseBackendTimestamp(undefined)).toBeNull()
    expect(parseBackendTimestamp('yesterday-ish')).toBeNull()
    expect(parseBackendTimestamp('2026-13-45T99:99:99Z')).toBeNull()
  })
})

describe('formatTimeOfDayForDisplay and formatDateOnlyForDisplay', () => {
  it('writes the time of day alone, with optional seconds', () => {
    expect(formatTimeOfDayForDisplay(TODAY_MORNING, { timeFormat: '12h' })).toBe('9:05 AM')
    expect(formatTimeOfDayForDisplay(TODAY_MORNING, { timeFormat: '24h' })).toBe('09:05')
    expect(formatTimeOfDayForDisplay(new Date(2026, 11, 8, 15, 4, 9), { timeFormat: '24h' }, { includeSeconds: true })).toBe('15:04:09')
    expect(formatTimeOfDayForDisplay(new Date(2026, 11, 8, 15, 4, 9), { timeFormat: '12h' }, { includeSeconds: true })).toBe('3:04:09 PM')
  })

  it('writes a calendar date alone, always with the year', () => {
    expect(formatDateOnlyForDisplay(EARLIER_THIS_YEAR, { dateFormat: 'dmy_numeric' })).toBe('28/06/2026')
    expect(formatDateOnlyForDisplay(EARLIER_THIS_YEAR, { dateFormat: 'ymd_numeric' })).toBe('2026-06-28')
    expect(formatDateOnlyForDisplay(EARLIER_THIS_YEAR, { dateFormat: 'mdy_text' })).toMatch(/^[A-Za-z]+\.? 28, 2026$/)
  })

  it('returns an empty string for missing or unparseable input', () => {
    expect(formatTimeOfDayForDisplay(null)).toBe('')
    expect(formatTimeOfDayForDisplay('nonsense')).toBe('')
    expect(formatDateOnlyForDisplay(undefined)).toBe('')
    expect(formatDateOnlyForDisplay('nonsense')).toBe('')
  })
})

describe('formatBackendTimestampForDisplay', () => {
  const absoluteIso = { style: 'absolute', dateFormat: 'ymd_numeric', timeFormat: '24h' } as const

  it('reads an offset-less T timestamp as local wall-clock time', () => {
    expect(formatBackendTimestampForDisplay('2026-12-08T09:05:00', absoluteIso)).toBe('2026-12-08 09:05')
  })

  it('reads a space-separated SQLite timestamp as UTC', () => {
    const expected = formatTimestampForDisplay(new Date(Date.UTC(2026, 11, 8, 9, 5, 0)), absoluteIso)
    expect(formatBackendTimestampForDisplay('2026-12-08 09:05:00', absoluteIso)).toBe(expected)
  })

  it('can read every offset-less shape as UTC for stores that write them that way', () => {
    const expected = formatTimestampForDisplay(new Date(Date.UTC(2026, 11, 8, 9, 5, 0)), absoluteIso)
    expect(formatBackendTimestampForDisplay('2026-12-08T09:05:00', absoluteIso, { offsetlessIsUtc: true })).toBe(expected)
  })

  it('keeps unreadable text and returns an empty string for blank input', () => {
    expect(formatBackendTimestampForDisplay('sometime last week', absoluteIso)).toBe('sometime last week')
    expect(formatBackendTimestampForDisplay('   ', absoluteIso)).toBe('')
    expect(formatBackendTimestampForDisplay(null, absoluteIso)).toBe('')
    expect(formatBackendTimestampForDisplay(undefined, absoluteIso)).toBe('')
  })

  it('applies the relative style against the supplied clock', () => {
    expect(formatBackendTimestampForDisplay('2026-12-08T09:05:00', { style: 'relative', timeFormat: '12h' }, { now: NOW })).toBe('Today, 9:05 AM')
  })
})

describe('normalizeDateDisplayPreferences', () => {
  it('fills a payload from a host that predates the new fields', () => {
    expect(normalizeDateDisplayPreferences({ style: 'absolute' })).toEqual({
      style: 'absolute',
      dateFormat: 'system',
      timeFormat: 'system',
    })
  })

  it('replaces unrecognized values with the defaults', () => {
    expect(normalizeDateDisplayPreferences({ style: 'weird', dateFormat: 'yy', timeFormat: '36h' })).toEqual(DEFAULT_DATE_DISPLAY_PREFERENCES)
    expect(normalizeDateDisplayPreferences(null)).toEqual(DEFAULT_DATE_DISPLAY_PREFERENCES)
  })

  it('keeps recognized values', () => {
    expect(normalizeDateDisplayPreferences({ style: 'relative', dateFormat: 'dmy_text', timeFormat: '24h' })).toEqual({
      style: 'relative',
      dateFormat: 'dmy_text',
      timeFormat: '24h',
    })
  })
})
