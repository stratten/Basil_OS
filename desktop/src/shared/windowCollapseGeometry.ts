/**
 * Pure geometry port of Basil's `WindowChromeCollapse.swift`, in Electron screen coordinates (origin at the top left, y grows downward).
 *
 * A window collapses in place by keeping its top edge and the horizontal edge nearest its position. Expanding restores the saved frame when the compact window was not moved; otherwise it picks the anchor that keeps the expanded frame on screen.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export type CollapseAnchor = 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight';

const ALL_ANCHORS: readonly CollapseAnchor[] = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'];

/** 100%-text-size cap on a compact window's width, matching `WindowChromeCollapse.compactWidthCap`. */
export const COMPACT_WIDTH_CAP = 400;

const MOVEMENT_TOLERANCE = 1;

/** `TextScaleStep.steps`. */
const TEXT_SCALE_STEPS = [0.9, 1.0, 1.1, 1.25, 1.4] as const;

/** `TextScaleStep.windowScale(for:)`: the nearest text size step, never below 1, because the 90% step already fits a window's base size. */
export function windowScaleFor(textScale: number): number {
  if (!Number.isFinite(textScale)) return 1;
  let nearest: number = TEXT_SCALE_STEPS[0];
  for (const step of TEXT_SCALE_STEPS) {
    const distance = Math.abs(step - textScale);
    const best = Math.abs(nearest - textScale);
    if (distance < best || (distance === best && step < nearest)) nearest = step;
  }
  return Math.max(1, nearest);
}

/** `TextScaleStep.scaledExtent`. */
export function scaledWindowExtent(base: number, textScale: number): number {
  return Math.round(base * windowScaleFor(textScale));
}

export function compactSizeWithinWorkArea(preferred: Size, workArea: Rect, textScale: number): Size {
  return {
    width: Math.round(Math.min(Math.max(preferred.width, 1), scaledWindowExtent(COMPACT_WIDTH_CAP, textScale), workArea.width)),
    height: Math.round(Math.min(Math.max(preferred.height, 1), workArea.height)),
  };
}

export function collapseAnchor(frame: Rect, workArea: Rect): CollapseAnchor {
  const distanceToLeftEdge = Math.abs(frame.x - workArea.x);
  const distanceToRightEdge = Math.abs(workArea.x + workArea.width - (frame.x + frame.width));
  return distanceToLeftEdge <= distanceToRightEdge ? 'topLeft' : 'topRight';
}

export function frameAnchoredAt(anchor: CollapseAnchor, frame: Rect, size: Size): Rect {
  const right = frame.x + frame.width;
  const bottom = frame.y + frame.height;
  switch (anchor) {
    case 'topLeft':
      return { x: frame.x, y: frame.y, width: size.width, height: size.height };
    case 'topRight':
      return { x: right - size.width, y: frame.y, width: size.width, height: size.height };
    case 'bottomLeft':
      return { x: frame.x, y: bottom - size.height, width: size.width, height: size.height };
    case 'bottomRight':
      return { x: right - size.width, y: bottom - size.height, width: size.width, height: size.height };
  }
}

export function computeCollapsedBounds(current: Rect, compactSize: Size, workArea: Rect): Rect {
  return clampRectToWorkArea(frameAnchoredAt(collapseAnchor(current, workArea), current, compactSize), workArea);
}

function anchorAwayFromNearestEdge(frame: Rect, workArea: Rect): CollapseAnchor {
  const useLeft = frame.x + frame.width / 2 <= workArea.x + workArea.width / 2;
  const useTop = frame.y + frame.height / 2 <= workArea.y + workArea.height / 2;
  if (useLeft) return useTop ? 'topLeft' : 'bottomLeft';
  return useTop ? 'topRight' : 'bottomRight';
}

export function computeExpandedBounds(
  savedExpanded: Rect,
  initialCompact: Rect,
  currentCompact: Rect,
  workArea: Rect,
): Rect {
  if (approximatelyEqual(initialCompact, currentCompact)) {
    return clampRectToWorkArea(savedExpanded, workArea);
  }
  const size: Size = {
    width: Math.min(savedExpanded.width, workArea.width),
    height: Math.min(savedExpanded.height, workArea.height),
  };
  const preferred = anchorAwayFromNearestEdge(currentCompact, workArea);
  const candidates = [preferred, ...ALL_ANCHORS.filter((anchor) => anchor !== preferred)].map((anchor) =>
    frameAnchoredAt(anchor, currentCompact, size),
  );
  const fullyVisible = candidates.find((frame) => containsRect(workArea, frame));
  if (fullyVisible) return fullyVisible;
  const best = candidates.reduce((a, b) => (intersectionArea(b, workArea) > intersectionArea(a, workArea) ? b : a));
  return clampRectToWorkArea(best, workArea);
}

/** Grows a window to at least `requested` (never smaller than it is) while keeping its top-left corner, matching `WindowChromeCollapse.applyContentResize`. */
export function computeContentResizeBounds(current: Rect, requested: Size, minSize: Size, workArea: Rect): Rect {
  const size: Size = {
    width: Math.min(Math.max(requested.width, current.width, minSize.width), workArea.width),
    height: Math.min(Math.max(requested.height, current.height, minSize.height), workArea.height),
  };
  return clampRectToWorkArea(frameAnchoredAt('topLeft', current, size), workArea);
}

/** Sets a window to exactly `requested` (floored at `minSize`) while keeping its top-left corner, matching `WindowChromeCollapse.applyLayoutResize`. */
export function computeLayoutResizeBounds(current: Rect, requested: Size, minSize: Size, workArea: Rect, anchor: CollapseAnchor = 'topLeft'): Rect {
  const size: Size = {
    width: Math.min(Math.max(requested.width, minSize.width), workArea.width),
    height: Math.min(Math.max(requested.height, minSize.height), workArea.height),
  };
  return clampRectToWorkArea(frameAnchoredAt(anchor, current, size), workArea);
}

export function clampRectToWorkArea(rect: Rect, workArea: Rect): Rect {
  const width = Math.min(rect.width, workArea.width);
  const height = Math.min(rect.height, workArea.height);
  return {
    x: Math.round(Math.min(Math.max(rect.x, workArea.x), workArea.x + workArea.width - width)),
    y: Math.round(Math.min(Math.max(rect.y, workArea.y), workArea.y + workArea.height - height)),
    width: Math.round(width),
    height: Math.round(height),
  };
}

/** `WindowChromeCollapse.verticallyGrownFrame`: grows down from a fixed top edge to `minimumHeight`, never shrinks, and stays on screen. */
export function verticallyGrownBounds(current: Rect, minimumHeight: number, workArea: Rect): Rect {
  const targetHeight = Math.min(Math.max(current.height, minimumHeight), workArea.height);
  if (targetHeight <= current.height + MOVEMENT_TOLERANCE) return current;
  return clampRectToWorkArea({ ...current, height: targetHeight }, workArea);
}

export function approximatelyEqual(a: Rect, b: Rect): boolean {
  return (
    Math.abs(a.x - b.x) <= MOVEMENT_TOLERANCE &&
    Math.abs(a.y - b.y) <= MOVEMENT_TOLERANCE &&
    Math.abs(a.width - b.width) <= MOVEMENT_TOLERANCE &&
    Math.abs(a.height - b.height) <= MOVEMENT_TOLERANCE
  );
}

function containsRect(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

function intersectionArea(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return Math.max(0, width) * Math.max(0, height);
}

export function easeInOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped < 0.5 ? 4 * clamped * clamped * clamped : 1 - Math.pow(-2 * clamped + 2, 3) / 2;
}

export function interpolateRect(from: Rect, to: Rect, progress: number): Rect {
  const k = easeInOutCubic(progress);
  return {
    x: Math.round(from.x + (to.x - from.x) * k),
    y: Math.round(from.y + (to.y - from.y) * k),
    width: Math.round(from.width + (to.width - from.width) * k),
    height: Math.round(from.height + (to.height - from.height) * k),
  };
}
