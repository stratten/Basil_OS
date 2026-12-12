import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyHostDateDisplayPreferences } from '@shared/format/dateDisplayStore';
import {
  formatTodoDateOnly,
  isTodoDueDateOverdue,
  localTodayDateOnly,
  parseTodoDateOnlyAsLocalDate,
  todoDateOnly,
} from './todoDates';

describe('todoDateOnly', () => {
  it('extracts the YYYY-MM-DD substring from a UTC-midnight instant string', () => {
    expect(todoDateOnly('2026-09-13T00:00:00.000Z')).toBe('2026-09-13');
  });
});

describe('parseTodoDateOnlyAsLocalDate', () => {
  it('builds a local Date from the Y/M/D components without a UTC round-trip', () => {
    const parsed = parseTodoDateOnlyAsLocalDate('2026-09-13T00:00:00.000Z');
    expect(parsed.getFullYear()).toBe(2026);
    expect(parsed.getMonth()).toBe(8);
    expect(parsed.getDate()).toBe(13);
  });
});

describe('formatTodoDateOnly and isTodoDueDateOverdue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('never flags a due date of today as overdue, in any timezone offset', () => {
    // Late in the evening of September 13 in the machine's own timezone, so the local calendar day is September 13 wherever the test runs.
    vi.setSystemTime(new Date(2026, 8, 13, 23, 30));
    expect(isTodoDueDateOverdue('2026-09-13T00:00:00.000Z')).toBe(false);
  });

  it('flags a due date of yesterday as overdue', () => {
    vi.setSystemTime(new Date('2026-09-13T12:00:00.000Z'));
    expect(isTodoDueDateOverdue('2026-09-12T00:00:00.000Z')).toBe(true);
  });

  it('does not flag a due date of today as overdue right after local midnight in a negative-offset zone', () => {
    // Simulates the exact failure mode from the bug report: the stored value
    // is UTC midnight of "today", but the current instant is already past
    // that UTC midnight while it is still "today" in a negative-offset
    // timezone (e.g. US Eastern, UTC-4). A naive instant comparison
    // (`new Date(due_at) < new Date()`) would incorrectly flag this overdue.
    vi.setSystemTime(new Date('2026-09-13T04:00:00.000Z'));
    expect(isTodoDueDateOverdue('2026-09-13T00:00:00.000Z')).toBe(false);
  });

  it('formats a date-only value as that calendar day regardless of a UTC round-trip', () => {
    expect(formatTodoDateOnly('2026-09-13T00:00:00.000Z', { dateFormat: 'ymd_numeric' })).toBe('2026-09-13');
    expect(formatTodoDateOnly('2026-09-13T00:00:00.000Z', { dateFormat: 'dmy_numeric' })).toBe('13/09/2026');
    expect(formatTodoDateOnly('2026-09-13T00:00:00.000Z', { dateFormat: 'mdy_numeric' })).toBe('09/13/2026');
    expect(formatTodoDateOnly('2026-09-13T00:00:00.000Z', { dateFormat: 'mdy_text' })).toMatch(/^[A-Z][a-z]{2} 13, 2026$/);
  });

  it('follows the date format the host has pushed when no format is passed', () => {
    applyHostDateDisplayPreferences({ style: 'relative', dateFormat: 'dmy_text', timeFormat: 'system' });
    try {
      expect(formatTodoDateOnly('2026-09-13T00:00:00.000Z')).toMatch(/^13 [A-Z][a-z]{2} 2026$/);
    } finally {
      applyHostDateDisplayPreferences(undefined);
    }
  });

  it('computes local "today" using the local calendar day, not the UTC day', () => {
    vi.setSystemTime(new Date('2026-09-13T12:00:00.000Z'));
    const today = new Date();
    const expected = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    expect(localTodayDateOnly()).toBe(expected);
  });
});
