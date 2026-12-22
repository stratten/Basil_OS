import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ConstellationFollowUpBadge, { ConstellationFollowUpPill } from '../ConstellationFollowUpBadge';
import {
  FOLLOW_UP_COUNTDOWN_WINDOW_SECONDS,
  followUpBadgeText,
  followUpDueMs,
  followUpSentence,
} from '../constellationFollowUp';

const NOW = new Date(2026, 11, 21, 12, 0, 0).getTime();
const inSeconds = (seconds: number) => NOW + seconds * 1000;

describe('followUpDueMs', () => {
  it('reads an ISO time, and gives null for nothing or for text that is not a time', () => {
    expect(followUpDueMs('2026-12-21T23:51:32Z')).toBe(Date.parse('2026-12-21T23:51:32Z'));
    expect(followUpDueMs(null)).toBeNull();
    expect(followUpDueMs(undefined)).toBeNull();
    expect(followUpDueMs('')).toBeNull();
    expect(followUpDueMs('not-a-date')).toBeNull();
  });
});

describe('followUpBadgeText', () => {
  it('counts down in minutes and seconds when the check is close', () => {
    expect(followUpBadgeText(inSeconds(270), NOW)).toBe('4:30');
    expect(followUpBadgeText(inSeconds(9), NOW)).toBe('0:09');
    expect(followUpBadgeText(inSeconds(FOLLOW_UP_COUNTDOWN_WINDOW_SECONDS), NOW)).toBe('15:00');
  });

  it('says now once the check is due or overdue', () => {
    expect(followUpBadgeText(NOW, NOW)).toBe('now');
    expect(followUpBadgeText(inSeconds(-120), NOW)).toBe('now');
  });

  it('shows the local clock time rather than a countdown when the check is farther out', () => {
    const text = followUpBadgeText(inSeconds(75 * 60), NOW);
    expect(text).toMatch(/1:15/);
    expect(text).not.toMatch(/^\d+:\d\d$/);
  });

  it('includes the date when the check is on another day', () => {
    const tomorrow = new Date(2026, 11, 22, 9, 30, 0).getTime();
    expect(followUpBadgeText(tomorrow, NOW)).toMatch(/22|Dec/);
  });
});

describe('followUpSentence', () => {
  it('reads as a sentence for each of the three states', () => {
    expect(followUpSentence(inSeconds(270), NOW)).toBe('Checking again in 4:30');
    expect(followUpSentence(inSeconds(-5), NOW)).toBe('Checking again now');
    expect(followUpSentence(inSeconds(75 * 60), NOW)).toMatch(/^Checking again at .*1:15/);
  });
});

describe('the follow-up badge placement', () => {
  const placementOf = (radius: number) => {
    const markup = renderToStaticMarkup(
      <svg>
        <ConstellationFollowUpBadge dueMs={Date.now() + 5 * 60 * 1000} radius={radius} />
      </svg>,
    );
    const match = /transform="translate\((-?[\d.]+), (-?[\d.]+)\) scale\(([\d.]+)\)"/.exec(markup);
    expect(match).not.toBeNull();
    return { x: Number(match![1]), y: Number(match![2]), scale: Number(match![3]) };
  };

  it('centers the badge on the orb', () => {
    const { x, y, scale } = placementOf(30);
    expect(x).toBeLessThan(0);
    expect(y).toBeCloseTo((17 * scale) / 2, 2);
  });

  it('sizes the badge from the orb, so it grows and shrinks with the orb as the map is zoomed', () => {
    const small = placementOf(10);
    const large = placementOf(40);
    expect(large.scale).toBeCloseTo(small.scale * 4, 3);
  });

  it('keeps the badge inside the orb', () => {
    for (const radius of [8, 16, 30, 60]) {
      const { x } = placementOf(radius);
      expect(-2 * x).toBeLessThanOrEqual(2 * radius);
    }
  });
});

describe('the follow-up badge and pill', () => {
  it('draw the clock text inside the map badge and the sentence in the inspector pill', () => {
    const due = Date.now() + 5 * 60 * 1000;
    const badge = renderToStaticMarkup(
      <svg>
        <ConstellationFollowUpBadge dueMs={due} radius={20} />
      </svg>,
    );
    expect(badge).toContain('data-testid="constellation-follow-up-badge"');
    expect(badge).toMatch(/>(4:5\d|5:00)</);
    const pill = renderToStaticMarkup(<ConstellationFollowUpPill dueMs={due} />);
    expect(pill).toContain('data-testid="constellation-follow-up-pill"');
    expect(pill).toMatch(/Checking again in (4:5\d|5:00)/);
  });
});
