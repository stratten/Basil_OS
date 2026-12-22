import { screen, type BrowserWindow } from 'electron';
import {
  approximatelyEqual,
  clampRectToWorkArea,
  collapseAnchor,
  compactSizeWithinWorkArea,
  frameAnchoredAt,
  computeCollapsedBounds,
  computeContentResizeBounds,
  computeExpandedBounds,
  scaledWindowExtent,
  type Rect,
  type Size,
} from '../../shared/windowCollapseGeometry';
import type { WindowSpec } from '../../shared/windowManifest';

const UNLIMITED_NATIVE_EXTENT = 1_000_000;

/** Mirrors `WindowChromeCollapse.State`: what to restore when the window expands. */
export interface CollapseState {
  expandedBounds: Rect;
  initialCompactBounds: Rect;
  minSize: Size;
  maxSize: Size;
}

export interface CollapsibleWindow {
  spec: WindowSpec;
  browserWindow: BrowserWindow;
  collapsed: boolean;
  collapseState: CollapseState | null;
}

export interface CollapseOptions {
  animated?: boolean;
  fallbackExpandedSize?: Size;
  overrideExpandedSize?: Size;
}

/**
 * Port of `WindowCollapseController.setCollapsed` + `WindowChromeCollapse`. `preferredCompactSize` is used as given, because the page already accounts for text size; the manifest's compact size is scaled by the current text size. Returns false when the window has no compact size to collapse to.
 */
export function applyWindowCollapse(
  record: CollapsibleWindow,
  collapsed: boolean,
  preferredCompactSize: Size | undefined,
  options: CollapseOptions,
  textScale: number,
  glide: (target: Rect, durationMs: number) => void,
): boolean {
  const durationMs = options.animated === false ? 0 : 220;
  const win = record.browserWindow;
  const current = win.getBounds();
  const workArea = screen.getDisplayMatching(current).workArea;

  if (collapsed) {
    const fromSpec = record.spec.compactSize;
    const requested =
      preferredCompactSize ?? (fromSpec ? { width: scaledWindowExtent(fromSpec.width, textScale), height: scaledWindowExtent(fromSpec.height, textScale) } : null);
    if (!requested) return false;
    const clamped = compactSizeWithinWorkArea(
      { width: record.collapsed ? requested.width : Math.min(current.width, requested.width), height: requested.height },
      workArea,
      textScale,
    );
    const target = computeCollapsedBounds(current, clamped, workArea);
    if (!record.collapseState) {
      const [minWidth, minHeight] = win.getMinimumSize();
      const [maxWidth, maxHeight] = win.getMaximumSize();
      record.collapseState = {
        expandedBounds: current,
        initialCompactBounds: target,
        minSize: { width: minWidth, height: minHeight },
        maxSize: { width: maxWidth, height: maxHeight },
      };
    } else if (approximatelyEqual(record.collapseState.initialCompactBounds, current)) {
      // The page re-measured its compact size without the person moving the window; it still counts as unmoved.
      record.collapseState.initialCompactBounds = target;
    }
    record.collapsed = true;
    // Electron clamps setBounds to the minimum size, so the constraints must drop to the compact size first.
    win.setMinimumSize(clamped.width, clamped.height);
    win.setMaximumSize(clamped.width, clamped.height);
    glide(target, durationMs);
    return true;
  }

  const saved = record.collapseState;
  record.collapsed = false;
  record.collapseState = null;
  if (!saved) {
    // A window created already compact has no saved state; it grows to the fallback size as a content resize does.
    const fallback = options.overrideExpandedSize ?? options.fallbackExpandedSize;
    if (fallback) glide(computeContentResizeBounds(current, fallback, { width: 0, height: 0 }, workArea), durationMs);
    return true;
  }
  // A window that opened collapsed never had an expanded frame; it grows to the fallback size away from the nearest screen edge.
  const fallback = options.fallbackExpandedSize;
  const override = options.overrideExpandedSize;
  const openedCollapsed = fallback && saved.expandedBounds.width <= current.width && saved.expandedBounds.height <= current.height;
  // `expand(overrideSize:)`: the page's measured expanded size, never smaller than the compact frame, grown from the top-left corner.
  // A compact frame that has not moved since it collapsed expands back from the corner of its saved frame, so it returns exactly where it was; a moved one grows from its own top-left. `applyFrame` clamps every target onto the window's own screen, so a widget collapsed near a screen edge never expands onto the next display.
  const overrideFrame = (size: Size): Rect =>
    approximatelyEqual(saved.initialCompactBounds, current)
      ? frameAnchoredAt(collapseAnchor(saved.expandedBounds, workArea), saved.expandedBounds, size)
      : frameAnchoredAt('topLeft', current, size);
  const target = override
    ? clampRectToWorkArea(
        overrideFrame({
          width: Math.round(Math.min(Math.max(override.width, current.width), workArea.width)),
          height: Math.round(Math.min(Math.max(override.height, current.height), workArea.height)),
        }),
        workArea,
      )
    : openedCollapsed
      ? computeExpandedBounds({ ...current, ...fallback }, { ...current, width: 0, height: 0 }, current, workArea)
      : computeExpandedBounds(saved.expandedBounds, saved.initialCompactBounds, current, workArea);
  // A zero maximum means unlimited in Electron, but on macOS Electron then leaves the window's native maximum at the compact size, which turns the title-bar double-click zoom into a shrink. A large finite maximum first resets the native one.
  win.setMaximumSize(UNLIMITED_NATIVE_EXTENT, UNLIMITED_NATIVE_EXTENT);
  win.setMaximumSize(
    saved.maxSize.width === 0 ? 0 : Math.max(saved.maxSize.width, target.width),
    saved.maxSize.height === 0 ? 0 : Math.max(saved.maxSize.height, target.height),
  );
  win.setMinimumSize(Math.min(saved.minSize.width, workArea.width), Math.min(saved.minSize.height, workArea.height));
  glide(target, durationMs);
  return true;
}
