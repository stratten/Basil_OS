import { watchHostWindowSettle } from './watchHostWindowSettle';

/** Marks an element that holds heavy, reflowing content (a long transcript). While the host window or the layout around it is moving, the element's contents are held at their current width and faded out, then released and faded back in once the motion has settled. The element's own box keeps moving with the layout. The rules are in `host-resize-freeze.css`. */
export const HOST_RESIZE_REGION_ATTRIBUTE = 'data-host-resize-region';
/** Set on a region for as long as it is held. The CSS keys on this attribute. */
export const HOST_RESIZE_PINNED_ATTRIBUTE = 'data-host-resize-pinned';

const PINNED_WIDTH_PROPERTY = '--host-resize-pinned-width';
const REGION_SELECTOR = `[${HOST_RESIZE_REGION_ATTRIBUTE}]`;
const NO_MOTION_GRACE_MS = 200;
const MAX_WAIT_MS = 1500;

let cancelWatch: (() => void) | null = null;

/** Releases every held region immediately and stops watching. Called when the motion settles; also exported so a test can reset the page. */
export function endHostResize(): void {
  cancelWatch?.();
  cancelWatch = null;
  if (typeof document === 'undefined') return;
  document.querySelectorAll<HTMLElement>(`[${HOST_RESIZE_PINNED_ATTRIBUTE}]`).forEach((region) => {
    region.removeAttribute(HOST_RESIZE_PINNED_ATTRIBUTE);
    region.style.removeProperty(PINNED_WIDTH_PROPERTY);
  });
}

/**
 * Holds the contents of every region at its current width and fades them out until the host window and the layout around it stop moving.
 *
 * Resizing a window, or animating a sidebar beside a transcript, changes the transcript's width on every animation frame, and the browser re-wraps all of its text each time. That cost grows with the amount of text, so a long chain stutters. Holding the contents at a fixed width means the text is laid out once, when it is released. Fading it hides that one reflow. The region itself is not held, so a panel sliding in beside it still pushes it narrower smoothly.
 *
 * Call it in the same commit as the change that starts the motion, so the width it measures is the width before the motion. It is safe to call again while a hold is active: regions already held keep their width, any region mounted since is held too, and the wait starts over.
 */
export function beginHostResize(): void {
  if (typeof document === 'undefined') return;
  const regions = document.querySelectorAll<HTMLElement>(REGION_SELECTOR);
  if (regions.length === 0) return;

  regions.forEach((region) => {
    if (region.hasAttribute(HOST_RESIZE_PINNED_ATTRIBUTE)) return;
    region.style.setProperty(PINNED_WIDTH_PROPERTY, `${region.getBoundingClientRect().width}px`);
    region.setAttribute(HOST_RESIZE_PINNED_ATTRIBUTE, '');
  });

  cancelWatch?.();
  cancelWatch = watchHostWindowSettle(endHostResize, {
    maxWaitMs: MAX_WAIT_MS,
    noMotionGraceMs: NO_MOTION_GRACE_MS,
    awaitLayoutTransitions: true,
    ignoreTransitionsWithin: REGION_SELECTOR,
  });
}

/** For a resize request sent to the host: holds the regions only when the request would change the window's width. A change in height alone does not re-wrap text, so it is not worth hiding anything for. */
export function beginHostResizeForRequestedWidth(requestedWidth: number): void {
  if (Math.abs(requestedWidth - window.innerWidth) < 1) return;
  beginHostResize();
}
