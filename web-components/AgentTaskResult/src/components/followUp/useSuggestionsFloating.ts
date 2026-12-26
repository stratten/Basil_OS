import { useEffect, useState, type RefObject } from 'react';

function nearestScroller(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
}

/** Tells whether the suggestion pills are floating above the place where they rest. The marker sits in the normal flow right after the pills' resting place, so while that place is below the bottom edge of the scrolling area the pills are held up on screen instead of resting, and once the marker is on screen (or has been scrolled past) they are resting. Without IntersectionObserver the pills are treated as floating, which is the safe look because it only adds the soft blur. */
export function useSuggestionsFloating(markerRef: RefObject<HTMLElement | null>, active: boolean): boolean {
  const [floating, setFloating] = useState(false);
  useEffect(() => {
    const marker = markerRef.current;
    if (!active || !marker) return undefined;
    if (typeof IntersectionObserver === 'undefined') {
      setFloating(true);
      return undefined;
    }
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const rootBottom = entry.rootBounds ? entry.rootBounds.bottom : window.innerHeight;
      setFloating(entry.boundingClientRect.top > rootBottom);
    }, { root: nearestScroller(marker) });
    observer.observe(marker);
    return () => observer.disconnect();
  }, [markerRef, active]);
  return floating;
}
