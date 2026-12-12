import { useLayoutEffect, useState, type RefObject } from 'react';

/**
 * The height of the tallest child of `containerRef`, kept current as the children are added, removed and resized (typing in a card, a width change), or 0 while `enabled` is false or nothing has been measured. The decisions panel measures hidden copies of every open decision this way, so the one card on show can be given the room of the tallest and the actions under it stay where they are as the reader steps from one to the next.
 *
 * `signature` changes whenever the set of children changes, so the new ones are observed.
 */
export function useTallestChildHeight(containerRef: RefObject<HTMLElement | null>, enabled: boolean, signature: string): number {
  const [height, setHeight] = useState(0);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) {
      setHeight(0);
      return undefined;
    }
    const children = Array.from(container.children).filter((child): child is HTMLElement => child instanceof HTMLElement);
    const read = () => {
      const tallest = children.reduce((most, child) => Math.max(most, child.offsetHeight), 0);
      setHeight(previous => (previous === tallest ? previous : tallest));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(read);
    for (const child of children) observer.observe(child);
    return () => observer.disconnect();
  }, [containerRef, enabled, signature]);

  return height;
}
