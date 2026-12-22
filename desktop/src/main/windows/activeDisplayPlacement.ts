import type { Rect } from '../../shared/windowCollapseGeometry';

/** Window kinds that open centered on the display the person is working on (the one under the pointer), as the Swift Board is created on `NSScreen.main` each time it is presented. */
export const ACTIVE_DISPLAY_WINDOW_KINDS: ReadonlySet<string> = new Set(['basilBoard']);

function centerOf(rect: Rect): { x: number; y: number } {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

function contains(area: Rect, point: { x: number; y: number }): boolean {
  return point.x >= area.x && point.x < area.x + area.width && point.y >= area.y && point.y < area.y + area.height;
}

/** Window kinds that appear in the bottom-right corner of the display under the pointer each time they are shown, and grow upward, as the Swift `ScheduledRunMiniPanelWindowController.positionBottomRight` placed them. */
export const BOTTOM_RIGHT_WINDOW_KINDS: ReadonlySet<string> = new Set(['scheduledRuns']);

const BOTTOM_RIGHT_MARGIN = 16;

/** The frame `BOTTOM_RIGHT_MARGIN` inside the bottom-right corner of `workArea`, no larger than that area. */
export function bottomRightPlacement(size: { width: number; height: number }, workArea: Rect): Rect {
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  return {
    x: Math.round(Math.max(workArea.x, workArea.x + workArea.width - width - BOTTOM_RIGHT_MARGIN)),
    y: Math.round(Math.max(workArea.y, workArea.y + workArea.height - height - BOTTOM_RIGHT_MARGIN)),
    width,
    height,
  };
}

/** The frame that brings a window onto `activeWorkArea`, centered and no larger than that area, or null when the window's center is already on it so a window being re-shown keeps the place it was left. */
export function placementOnActiveDisplay(bounds: Rect, activeWorkArea: Rect): Rect | null {
  if (contains(activeWorkArea, centerOf(bounds))) return null;
  const width = Math.min(bounds.width, activeWorkArea.width);
  const height = Math.min(bounds.height, activeWorkArea.height);
  return {
    x: Math.round(activeWorkArea.x + (activeWorkArea.width - width) / 2),
    y: Math.round(activeWorkArea.y + (activeWorkArea.height - height) / 2),
    width,
    height,
  };
}
