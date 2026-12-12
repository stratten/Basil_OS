import { useEffect, type RefObject } from 'react';

const LINE_HEIGHT_PX = 16;
/** Sub-pixel scroll positions at fractional zoom leave a hair of distance that is not really scrollable, so this much counts as the end. */
const END_TOLERANCE_PX = 1;

function scrollsVertically(element: HTMLElement): boolean {
  const { overflowY } = getComputedStyle(element);
  return (overflowY === 'auto' || overflowY === 'scroll') && element.scrollHeight > element.clientHeight + END_TOLERANCE_PX;
}

function hasRoomToScroll(element: Element, deltaY: number): boolean {
  if (deltaY > 0) return element.scrollTop + element.clientHeight < element.scrollHeight - END_TOLERANCE_PX;
  return element.scrollTop > END_TOLERANCE_PX;
}

function wheelDeltaInPixels(event: WheelEvent, scroller: Element): number {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return event.deltaY * LINE_HEIGHT_PX;
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return event.deltaY * scroller.clientHeight;
  return event.deltaY;
}

/**
 * Hands a wheel scroll to the next scrollable container up once the innermost one under the pointer has reached its end in the direction of the scroll.
 *
 * A scroll area inside a scrolling page stops the page from moving while it still has room, which is right, but a gesture that began over it stays with it after it reaches its end, so the reader has to lift their fingers and start again to move the page. This sends each further wheel event to the nearest outer scroller that can move that way, so one continuous scroll runs through the inner area and then on through the page, downward and upward alike. The innermost scroller keeps the event while it has room, and nothing is changed when no outer container can move either, so the page's own end-of-scroll behavior is left alone. Horizontal scrolls and pinch-zoom (control with the wheel) are never touched.
 */
export function escalateWheel(event: WheelEvent): void {
  if (event.defaultPrevented || event.ctrlKey || event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
  const scrollers: HTMLElement[] = [];
  for (let node: Element | null = event.target instanceof Element ? event.target : null; node; node = node.parentElement) {
    if (node instanceof HTMLElement && scrollsVertically(node)) scrollers.push(node);
  }
  const [innermost, ...outer] = scrollers;
  if (!innermost || hasRoomToScroll(innermost, event.deltaY)) return;
  const candidates: Element[] = [...outer];
  if (document.scrollingElement) candidates.push(document.scrollingElement);
  const next = candidates.find(candidate => hasRoomToScroll(candidate, event.deltaY));
  if (!next) return;
  event.preventDefault();
  next.scrollTop += wheelDeltaInPixels(event, next);
}

/** Applies `escalateWheel` to everything inside `ref` while `enabled`. The listener is added natively and not through React, because React registers wheel handlers as passive and a passive handler cannot take the scroll over. `enabled` is in the dependencies so a container that mounts later is picked up. */
export function useWheelEscalation(ref: RefObject<HTMLElement | null>, enabled = true): void {
  useEffect(() => {
    const container = ref.current;
    if (!enabled || !container) return undefined;
    container.addEventListener('wheel', escalateWheel, { passive: false });
    return () => container.removeEventListener('wheel', escalateWheel);
  }, [ref, enabled]);
}
