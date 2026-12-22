import { useEffect, useState, type RefObject } from 'react';

/** The window host's report of where the pointer is, in window coordinates, or null once it has left the window. */
export const NATIVE_POINTER_EVENT = 'basilAgentTaskNativePointer';

export type NativePointer = { x: number; y: number } | null;

/** Whether a window-coordinate pointer lies within a rectangle. The right and bottom edges are outside, the way a hit test treats them. */
export function isPointerWithin(pointer: NativePointer, rect: { left: number; top: number; right: number; bottom: number }): boolean {
  if (!pointer) return false;
  return pointer.x >= rect.left && pointer.x < rect.right && pointer.y >= rect.top && pointer.y < rect.bottom;
}

/**
 * True while the pointer is anywhere over the header element.
 *
 * The header is a window-drag area, and Chromium delivers no pointer events to the page over a drag area, so CSS `:hover` and `mouseenter` cannot see most of it. The window host watches the pointer against the window and dispatches `basilAgentTaskNativePointer`; this compares that against the header's own measured rectangle, so there is no separate hover area to keep in step with the layout. Outside the desktop host the event never fires and the CSS `:hover` rules do the work.
 */
export function useNativeHeaderPointer(headerRef: RefObject<HTMLElement | null>): boolean {
  const [over, setOver] = useState(false);

  useEffect(() => {
    const onPointer = (event: Event) => {
      const header = headerRef.current;
      const pointer = (event as CustomEvent<NativePointer>).detail ?? null;
      setOver(header ? isPointerWithin(pointer, header.getBoundingClientRect()) : false);
    };
    window.addEventListener(NATIVE_POINTER_EVENT, onPointer);
    return () => window.removeEventListener(NATIVE_POINTER_EVENT, onPointer);
  }, [headerRef]);

  return over;
}
