/** How far, in CSS pixels, a press may travel and still count as a click rather than a drag. */
export const CLICK_TRAVEL_LIMIT_PX = 6;

/** How long a single click on an orb waits for a second click before it selects the orb. */
export const DOUBLE_CLICK_WINDOW_MS = 250;

export interface ContextMenuPoint {
  clientX: number;
  clientY: number;
}

export interface ContextMenuGate<Hit> {
  /** Call when any pointer button goes down. */
  pressStarted(): void;
  /** Call from the `contextmenu` event with the orb under the pointer; returns true when the event was taken and the native menu should be suppressed. */
  contextMenuRequested(hit: Hit | null, point: ContextMenuPoint, travelPx: number): boolean;
  /** Call when the pointer button is released, or with `travelPx` of Infinity when the gesture was canceled. */
  released(point: ContextMenuPoint, travelPx: number): void;
}

/**
 * Opens the orb context menu when a right-click is released rather than when it starts.
 * macOS reports `contextmenu` on mouse-down, so a right-drag that begins on an orb would otherwise open the menu instead of panning.
 */
export function createContextMenuGate<Hit>(open: (hit: Hit, point: ContextMenuPoint) => void): ContextMenuGate<Hit> {
  let held = false;
  let pending: Hit | null = null;
  return {
    pressStarted() {
      held = true;
      pending = null;
    },
    contextMenuRequested(hit, point, travelPx) {
      if (hit === null) return false;
      if (held) {
        pending = hit;
        return true;
      }
      // Platforms that report `contextmenu` after the release have already finished the gesture.
      if (travelPx > CLICK_TRAVEL_LIMIT_PX) return false;
      open(hit, point);
      return true;
    },
    released(point, travelPx) {
      held = false;
      const hit = pending;
      pending = null;
      if (hit !== null && travelPx <= CLICK_TRAVEL_LIMIT_PX) open(hit, point);
    },
  };
}

export interface DeferredSelect<Hit> {
  /** Call for a plain click on an orb, or with null for a click on empty space. */
  clicked(hit: Hit | null): void;
  /** Call from the `dblclick` event: drops the pending select so the double-click only focuses. */
  doubleClicked(): void;
  /** Drops the pending select without running it. */
  cancel(): void;
}

/**
 * Holds a single click on an orb for a moment so a fast double-click can focus the orb without the side panel opening first.
 * A second click on the same orb cancels the select; a click anywhere else runs the pending select at once.
 */
export function createDeferredSelect<Hit extends { id: string }>(
  select: (hit: Hit) => void,
  delayMs: number = DOUBLE_CLICK_WINDOW_MS,
): DeferredSelect<Hit> {
  let pending: Hit | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const flush = () => {
    const hit = pending;
    pending = null;
    clearTimer();
    if (hit !== null) select(hit);
  };

  return {
    clicked(hit) {
      if (pending !== null && hit !== null && pending.id === hit.id) {
        pending = null;
        clearTimer();
        return;
      }
      flush();
      if (hit === null) return;
      pending = hit;
      timer = setTimeout(flush, delayMs);
    },
    doubleClicked() {
      pending = null;
      clearTimer();
    },
    cancel() {
      pending = null;
      clearTimer();
    },
  };
}
