import { describe, expect, it } from 'vitest';
import { companionResizedFrame, isAllowedExternalUrl, notetakerMinimumSize } from './meetingWindowChrome';

const visible = { x: 0, y: 25, width: 1440, height: 875 };

describe('Notetaker window layout', () => {
  it('follows the sidebar and the Companion growth for its minimum size', () => {
    expect(notetakerMinimumSize(false)).toEqual({ width: 826, height: 606 });
    expect(notetakerMinimumSize(true)).toEqual({ width: 480, height: 606 });
    expect(notetakerMinimumSize(false, 320)).toEqual({ width: 1146, height: 606 });
    expect(notetakerMinimumSize(true, -40)).toEqual({ width: 480, height: 606 });
  });

  it('grows only the right edge when there is room', () => {
    const resized = companionResizedFrame({ x: 100, y: 100, width: 920, height: 640 }, 320, visible, 826);
    expect(resized.frame).toEqual({ x: 100, y: 100, width: 1240, height: 640 });
    expect(resized.achievedDelta).toBe(320);
  });

  it('slides left at the screen edge and caps growth at the visible width', () => {
    const slid = companionResizedFrame({ x: 400, y: 100, width: 920, height: 640 }, 320, visible, 826);
    expect(slid.frame).toEqual({ x: 200, y: 100, width: 1240, height: 640 });
    const capped = companionResizedFrame({ x: 0, y: 100, width: 1300, height: 640 }, 400, visible, 826);
    expect(capped.frame.width).toBe(1440);
    expect(capped.frame.x).toBe(0);
    expect(capped.achievedDelta).toBe(140);
  });

  it('shrinks back without passing the main column floor and keeps the left edge', () => {
    const shrunk = companionResizedFrame({ x: 100, y: 100, width: 1000, height: 640 }, -320, visible, 826);
    expect(shrunk.frame).toEqual({ x: 100, y: 100, width: 826, height: 640 });
    expect(shrunk.achievedDelta).toBe(-174);
    const alreadyNarrow = companionResizedFrame({ x: 100, y: 100, width: 700, height: 640 }, -100, visible, 826);
    expect(alreadyNarrow.frame.width).toBe(700);
  });
});

describe('external links from meeting windows', () => {
  it('allows only web and mail links', () => {
    expect(isAllowedExternalUrl('https://example.com/a?b=c')).toBe(true);
    expect(isAllowedExternalUrl('http://example.com')).toBe(true);
    expect(isAllowedExternalUrl('mailto:someone@example.com')).toBe(true);
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedExternalUrl('not a url')).toBe(false);
    expect(isAllowedExternalUrl(42)).toBe(false);
  });
});
