import { describe, expect, it } from 'vitest';
import { BOTTOM_RIGHT_WINDOW_KINDS, bottomRightPlacement, placementOnActiveDisplay } from './activeDisplayPlacement';
import { computeLayoutResizeBounds } from '../../shared/windowCollapseGeometry';

const primary = { x: 0, y: 25, width: 1512, height: 920 };
const external = { x: 1512, y: -200, width: 2560, height: 1415 };

describe('placementOnActiveDisplay', () => {
  it('leaves a window that is already on the active display where it was', () => {
    expect(placementOnActiveDisplay({ x: 200, y: 100, width: 1120, height: 720 }, primary)).toBeNull();
  });

  it('centers a window from another display on the active one', () => {
    expect(placementOnActiveDisplay({ x: 200, y: 100, width: 1120, height: 720 }, external)).toEqual({ x: 2232, y: 148, width: 1120, height: 720 });
  });

  it('opens a window launched from the external display on that display, not on the primary one it defaults to', () => {
    const defaultedToPrimary = { x: 456, y: 150, width: 600, height: 700 };
    expect(placementOnActiveDisplay(defaultedToPrimary, external)).toEqual({ x: 2492, y: 158, width: 600, height: 700 });
    expect(placementOnActiveDisplay({ x: 2492, y: 158, width: 600, height: 700 }, external)).toBeNull();
  });

  it('shrinks a window larger than the active display to fit it', () => {
    expect(placementOnActiveDisplay({ x: 1600, y: 0, width: 2000, height: 1200 }, primary)).toEqual({ x: 0, y: 25, width: 1512, height: 920 });
  });
});

describe('bottomRightPlacement', () => {
  it('places the Scheduled Runs panel 16 points inside the bottom-right corner of the active display', () => {
    expect(BOTTOM_RIGHT_WINDOW_KINDS.has('scheduledRuns')).toBe(true);
    expect(bottomRightPlacement({ width: 320, height: 84 }, primary)).toEqual({ x: 1176, y: 845, width: 320, height: 84 });
    expect(bottomRightPlacement({ width: 320, height: 84 }, external)).toEqual({ x: 3736, y: 1115, width: 320, height: 84 });
  });

  it('keeps a panel larger than the display inside it', () => {
    expect(bottomRightPlacement({ width: 2000, height: 1200 }, primary)).toEqual({ x: 0, y: 25, width: 1512, height: 920 });
  });

  it('grows a bottom-right panel upward when its content gets taller', () => {
    const placed = bottomRightPlacement({ width: 320, height: 84 }, primary);
    const grown = computeLayoutResizeBounds(placed, { width: 320, height: 200 }, { width: 320, height: 84 }, primary, 'bottomRight');
    expect(grown).toEqual({ x: 1176, y: 729, width: 320, height: 200 });
    expect(grown.y + grown.height).toBe(placed.y + placed.height);
  });
});
