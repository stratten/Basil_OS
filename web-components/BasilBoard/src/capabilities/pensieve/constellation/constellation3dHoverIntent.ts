/** How long the pointer must rest on an item before it counts as hovered, and how long it must rest off it before the hover ends. The leave delay is shorter, so a hover never lingers. */
const ENTER_DELAY_MS = 85;
const LEAVE_DELAY_MS = 65;
/** The most often the pointer is hit-tested while it moves. */
export const HOVER_CHECK_INTERVAL_MS = 36;

export interface HoverIntentOptions {
  /** The item the view currently treats as hovered. */
  committed: () => string | null;
  /** Makes `id` (or nothing) the hovered item. Called only when it differs from `committed()`. */
  commit: (id: string | null) => void;
  /** While the view is being dragged the hover is left as it is. */
  isDragging: () => boolean;
  setTimer?: (callback: () => void, delayMs: number) => number;
  clearTimer?: (handle: number) => void;
}

export interface HoverIntent {
  /** The item under the pointer at its latest hit test, or null for empty space. */
  observe: (hitId: string | null) => void;
  /** A press begins. Any change still waiting is dropped, and what is hovered now is remembered as the item the pointer is on, so a later move off it is still noticed. */
  pressed: () => void;
  /** The pointer left the view, so nothing is hovered. */
  left: () => void;
  /** Drops any change still waiting. */
  cancel: () => void;
}

/** Decides when the item under the pointer becomes the hovered one. A change must hold briefly before it applies, so a pointer sweeping across the map does not flash every orb it passes. */
export function createHoverIntent(options: HoverIntentOptions): HoverIntent {
  const setTimer = options.setTimer ?? ((callback, delayMs) => window.setTimeout(callback, delayMs));
  const clearTimer = options.clearTimer ?? ((handle) => window.clearTimeout(handle));
  let waitingFor: string | null = options.committed();
  let timer: number | null = null;

  const cancel = () => {
    if (timer === null) return;
    clearTimer(timer);
    timer = null;
  };

  return {
    observe(hitId) {
      if (hitId === waitingFor) return;
      waitingFor = hitId;
      cancel();
      if (hitId === options.committed()) return;
      timer = setTimer(() => {
        timer = null;
        if (!options.isDragging() && waitingFor === hitId) options.commit(hitId);
      }, hitId ? ENTER_DELAY_MS : LEAVE_DELAY_MS);
    },
    pressed() {
      cancel();
      // Forgetting the hovered item here (rather than remembering it) is what used to leave it hovered for good: once the drag ended over empty space, "nothing" matched the forgotten value and no change was ever scheduled.
      waitingFor = options.committed();
    },
    left() {
      cancel();
      waitingFor = null;
      options.commit(null);
    },
    cancel,
  };
}
