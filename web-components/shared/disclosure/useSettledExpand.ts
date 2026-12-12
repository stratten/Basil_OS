import { useEffect, useRef, useState } from 'react';
import { watchHostWindowSettle } from '../motion/watchHostWindowSettle';

const MAX_WAIT_MS = 1000;

/**
 * Keeps window content hidden while the host window animates open.
 *
 * Collapsing hides content before the window shrinks, so the animation only has
 * to relayout a header. Expanding with the content already visible forces the
 * page to relayout and repaint on every animation frame. This hook returns
 * `true` immediately on collapse and, on expand, stays `true` until the
 * viewport has changed size and then stopped changing, so the window grows
 * around a header-only page and the content appears once it has settled.
 *
 * `MAX_WAIT_MS` is only a failsafe for hosts where no resize ever arrives (for
 * example a browser tab or a window that was already full size); it is not the
 * expected path.
 */
export function useSettledExpand(isCollapsed: boolean): boolean {
  const [contentCollapsed, setContentCollapsed] = useState(isCollapsed);
  const wasCollapsedRef = useRef(isCollapsed);

  useEffect(() => {
    const wasCollapsed = wasCollapsedRef.current;
    wasCollapsedRef.current = isCollapsed;

    if (isCollapsed) {
      setContentCollapsed(true);
      return undefined;
    }
    if (!wasCollapsed) return undefined;

    return watchHostWindowSettle(() => setContentCollapsed(false), { maxWaitMs: MAX_WAIT_MS });
  }, [isCollapsed]);

  return isCollapsed || contentCollapsed;
}
