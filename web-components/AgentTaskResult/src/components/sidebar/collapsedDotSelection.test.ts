import { describe, expect, it } from 'vitest';
import {
  COLLAPSED_DOT_WINDOW_MS,
  collapsedDotItems,
  collapsedDotLabel,
  collapsedDotStatusLabel,
  showsCollapsedDot,
} from './collapsedDotSelection';

const NOW = Date.parse('2026-12-08T14:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW - hours * 60 * 60 * 1000).toISOString();

function task(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task',
    status: 'completed',
    timestamp: hoursAgo(3),
    hasUnreadResult: false,
    needsApproval: false,
    isSelected: false,
    ...overrides,
  } as Parameters<typeof showsCollapsedDot>[0] & { id: string };
}

describe('showsCollapsedDot', () => {
  it('shows a finished task for a day after its last activity, and not after', () => {
    expect(showsCollapsedDot(task({ timestamp: hoursAgo(3) }), NOW)).toBe(true);
    expect(showsCollapsedDot(task({ timestamp: new Date(NOW - COLLAPSED_DOT_WINDOW_MS).toISOString() }), NOW)).toBe(true);
    expect(showsCollapsedDot(task({ timestamp: hoursAgo(24.5) }), NOW)).toBe(false);
    expect(showsCollapsedDot(task({ timestamp: hoursAgo(24 * 9) }), NOW)).toBe(false);
  });

  it.each(['processing', 'routing', 'capturing', 'awaitingInput', 'paused'])('always shows a task that is %s, however old', (status) => {
    expect(showsCollapsedDot(task({ status, timestamp: hoursAgo(24 * 30) }), NOW)).toBe(true);
  });

  it('always shows a task waiting on the reader, one with something unseen, and the one on screen', () => {
    expect(showsCollapsedDot(task({ needsApproval: true, timestamp: hoursAgo(100) }), NOW)).toBe(true);
    expect(showsCollapsedDot(task({ hasUnreadResult: true, timestamp: hoursAgo(100) }), NOW)).toBe(true);
    expect(showsCollapsedDot(task({ isSelected: true, timestamp: hoursAgo(100) }), NOW)).toBe(true);
  });

  it('shows a task whose time is missing or unreadable instead of hiding something the reader may be waiting on', () => {
    expect(showsCollapsedDot(task({ timestamp: undefined }), NOW)).toBe(true);
    expect(showsCollapsedDot(task({ timestamp: 'not a date' }), NOW)).toBe(true);
  });
});

describe('collapsedDotItems', () => {
  it('keeps the order the list already has and drops only the tasks that are old and quiet', () => {
    const items = [
      task({ id: 'running', status: 'processing', timestamp: hoursAgo(50) }),
      task({ id: 'recent', timestamp: hoursAgo(2) }),
      task({ id: 'old', timestamp: hoursAgo(30) }),
      task({ id: 'earlier-today', timestamp: hoursAgo(20) }),
    ];

    expect(collapsedDotItems(items, NOW).map(item => item.id)).toEqual(['running', 'recent', 'earlier-today']);
  });

  it('is empty for no tasks', () => {
    expect(collapsedDotItems([], NOW)).toEqual([]);
  });
});

describe('collapsedDotStatusLabel', () => {
  const label = (overrides: Record<string, unknown>) => collapsedDotStatusLabel({
    status: 'completed',
    hasUnreadResult: false,
    isSelected: false,
    ...overrides,
  } as Parameters<typeof collapsedDotStatusLabel>[0]);

  it('says what the dot means for each state', () => {
    expect(label({ status: 'processing' })).toBe('Running');
    expect(label({ status: 'awaitingInput' })).toBe('Your turn');
    expect(label({ status: 'paused' })).toBe('Paused');
    expect(label({ status: 'failed' })).toBe('Failed');
    expect(label({ status: 'canceled' })).toBe('Canceled');
    expect(label({ status: 'completed' })).toBe('Finished');
    expect(label({ status: 'completed', resultSeverity: 'warning' })).toBe('Finished with warnings');
    expect(label({ status: 'completed', waitingToCheck: true })).toBe('Waiting to check again');
  });

  it('names what an unselected task needs from the reader, and not for the task already on screen', () => {
    expect(label({ status: 'processing', attentionPreview: 'Approval needed' })).toBe('Approval needed');
    expect(label({ status: 'processing', attentionPreview: 'Approval needed', isSelected: true })).toBe('Running');
  });
});

describe('collapsedDotLabel', () => {
  it('adds the title, and marks new activity only on a task that is not on screen', () => {
    const base = { status: 'completed', hasUnreadResult: true, isSelected: false } as Parameters<typeof collapsedDotLabel>[1];
    expect(collapsedDotLabel('Email triage', base)).toBe('Email triage. Finished, new activity');
    expect(collapsedDotLabel('Email triage', { ...base, isSelected: true })).toBe('Email triage. Finished');
    expect(collapsedDotLabel('Email triage', { ...base, hasUnreadResult: false })).toBe('Email triage. Finished');
  });
});
