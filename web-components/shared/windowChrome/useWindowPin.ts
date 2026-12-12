import { useCallback, useRef, useState } from 'react';

export interface WindowPinState {
  /** True while the window is pinned to the desktop it is on. A new window is never pinned. */
  isPinned: boolean;
  /** Flips the state, then tells the host, so the host's window and the page's button always agree. */
  togglePin: () => void;
}

/**
 * The page-side state of a window's pin.
 *
 * Pinned means the window stays on the desktop it is on and stacks like an ordinary window; unpinned means it floats and follows the person across every desktop. Every window starts unpinned, which is also how the host creates it, so the page needs no value from the host. `postPinned` is the window's own bridge call, which sends the new state to its native host so the host can apply it with `applyDesktopPin`. It should be a stable function, such as one exported from a bridge module.
 */
export function useWindowPin(postPinned: (pinned: boolean) => void): WindowPinState {
  const [isPinned, setIsPinned] = useState(false);
  // The latest state, read when the button is pressed. Reading it from a ref keeps the toggle a plain function with no side effect inside a state updater, which React may run twice.
  const pinnedRef = useRef(false);

  const togglePin = useCallback(() => {
    const next = !pinnedRef.current;
    pinnedRef.current = next;
    setIsPinned(next);
    postPinned(next);
  }, [postPinned]);

  return { isPinned, togglePin };
}
