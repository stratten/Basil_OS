import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ screen: { getDisplayMatching: () => ({ scaleFactor: 2 }) } }));

import { formatWindowSize, traceClock } from './windowTrace';

describe('windowTrace', () => {
  it('formats local time to the millisecond with zero padding', () => {
    expect(traceClock(new Date(2026, 11, 16, 8, 5, 3, 7))).toBe('08:05:03.007');
    expect(traceClock(new Date(2026, 11, 16, 18, 22, 40, 570))).toBe('18:22:40.570');
  });

  it('reports the size in points and in device pixels', () => {
    expect(formatWindowSize({ width: 1120, height: 736 }, 2)).toBe('1120x736pt (2240x1472px)');
    expect(formatWindowSize({ width: 161, height: 224 }, 1.5)).toBe('161x224pt (242x336px)');
  });
});
