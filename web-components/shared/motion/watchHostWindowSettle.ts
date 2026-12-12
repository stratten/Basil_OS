const SETTLED_FRAME_COUNT = 3;
const DEFAULT_MAX_WAIT_MS = 1000;
const LAYOUT_TRANSITION_PROPERTIES = new Set(['width', 'min-width', 'max-width', 'flex-basis']);

export interface HostWindowSettleOptions {
  /** Failsafe for hosts where nothing ever moves, such as a browser tab or a window that was already full size. It is not the expected path. Defaults to one second. */
  maxWaitMs?: number;
  /** When set, settle after this long if the viewport never changed and no layout transition ever ran, so a request the host ignored does not hold the caller until the failsafe. Leave it unset to wait for motion. */
  noMotionGraceMs?: number;
  /** Also count a running CSS transition on `width`, `min-width`, `max-width` or `flex-basis` as motion, so an interior layout change that does not move the window (a sidebar opening inside a window that is already wide) is waited for too. */
  awaitLayoutTransitions?: boolean;
  /** A CSS selector. A layout transition whose target sits inside a match is ignored, so a progress bar inside the region being held back cannot keep the wait open. */
  ignoreTransitionsWithin?: string;
}

function hasRunningLayoutTransition(ignoreWithin: string | undefined): boolean {
  if (typeof document === 'undefined' || typeof document.getAnimations !== 'function' || typeof CSSTransition === 'undefined') {
    return false;
  }
  return document.getAnimations().some((animation) => {
    if (!(animation instanceof CSSTransition)) return false;
    // A transition that has been created but has not started painting yet still reports `running`; `pending` is a separate flag.
    if (animation.playState !== 'running') return false;
    if (!LAYOUT_TRANSITION_PROPERTIES.has(animation.transitionProperty)) return false;
    if (!ignoreWithin) return true;
    const target = (animation.effect as KeyframeEffect | null)?.target;
    return !(target instanceof Element && target.closest(ignoreWithin));
  });
}

/**
 * Calls `onSettled` once the host window has finished animating: the viewport has changed size and then stopped changing for a few frames.
 *
 * The host does not tell the page when a native window animation ends, so the page watches its own viewport, which is the signal every shared window helper uses (`useSettledExpand` is the first). Returns a function that cancels the watch without calling `onSettled`.
 *
 * The defaults reproduce the original `useSettledExpand` behavior exactly: wait for a viewport change and then for it to stop, with a one-second failsafe.
 */
export function watchHostWindowSettle(onSettled: () => void, options: HostWindowSettleOptions = {}): () => void {
  const {
    maxWaitMs = DEFAULT_MAX_WAIT_MS,
    noMotionGraceMs,
    awaitLayoutTransitions = false,
    ignoreTransitionsWithin,
  } = options;

  let lastWidth = window.innerWidth;
  let lastHeight = window.innerHeight;
  let sawMotion = false;
  let stableFrames = 0;
  const startedAt = performance.now();
  let frame = 0;

  const step = () => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const viewportChanged = width !== lastWidth || height !== lastHeight;
    if (viewportChanged) {
      lastWidth = width;
      lastHeight = height;
    }
    const transitioning = awaitLayoutTransitions && hasRunningLayoutTransition(ignoreTransitionsWithin);

    if (viewportChanged || transitioning) {
      sawMotion = true;
      stableFrames = 0;
    } else if (sawMotion) {
      stableFrames += 1;
    }

    const elapsed = performance.now() - startedAt;
    const settledAfterMotion = sawMotion && stableFrames >= SETTLED_FRAME_COUNT;
    const nothingMoved = !sawMotion && noMotionGraceMs !== undefined && elapsed >= noMotionGraceMs;
    if (settledAfterMotion || nothingMoved || elapsed >= maxWaitMs) {
      onSettled();
      return;
    }
    frame = window.requestAnimationFrame(step);
  };

  frame = window.requestAnimationFrame(step);
  return () => window.cancelAnimationFrame(frame);
}
