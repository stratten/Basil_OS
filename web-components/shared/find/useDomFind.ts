import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { applyFindHighlights, clearFindHighlights, collectFindRanges, scrollRangeIntoView } from './findText';
import { useFindCursor, type FindCursor } from './useFind';

const RESCAN_DELAY_MS = 150;

export interface DomFind extends FindCursor {
  count: number;
}

/** Searches the rendered text of a container: paints every match, scrolls the current one into view when the query or the position changes, and rescans (without scrolling) when the content changes, as it does while a reply streams. Owns the cursor over the matches it finds, so it returns the count together with the position and the next and previous actions. */
export function useDomFind({ containerRef, query, active }: {
  containerRef: RefObject<HTMLElement | null>;
  query: string;
  active: boolean;
}): DomFind {
  const [count, setCount] = useState(0);
  const { index, next, previous } = useFindCursor(count, query);
  const rangesRef = useRef<Range[]>([]);
  const indexRef = useRef(index);
  indexRef.current = index;
  const scrolledKeyRef = useRef('');

  const scan = useCallback(() => {
    const container = containerRef.current;
    const ranges = active && container ? collectFindRanges(container, query) : [];
    rangesRef.current = ranges;
    setCount(previousCount => (previousCount === ranges.length ? previousCount : ranges.length));
    applyFindHighlights(ranges, ranges.length === 0 ? -1 : Math.min(indexRef.current, ranges.length - 1));
  }, [active, containerRef, query]);

  useEffect(() => {
    if (!active) {
      rangesRef.current = [];
      scrolledKeyRef.current = '';
      setCount(0);
      clearFindHighlights();
      return undefined;
    }
    scan();
    const container = containerRef.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let observer: MutationObserver | undefined;
    if (container && typeof MutationObserver === 'function') {
      observer = new MutationObserver(() => {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(scan, RESCAN_DELAY_MS);
      });
      observer.observe(container, { childList: true, subtree: true, characterData: true });
    }
    return () => {
      observer?.disconnect();
      if (timer !== undefined) clearTimeout(timer);
      clearFindHighlights();
    };
  }, [active, containerRef, scan]);

  useEffect(() => {
    if (!active) return;
    const ranges = rangesRef.current;
    if (ranges.length === 0) {
      scrolledKeyRef.current = '';
      return;
    }
    const bounded = Math.min(index, ranges.length - 1);
    applyFindHighlights(ranges, bounded);
    const key = `${query}|${bounded}`;
    if (scrolledKeyRef.current === key) return;
    scrolledKeyRef.current = key;
    scrollRangeIntoView(ranges[bounded]);
  }, [active, count, index, query]);

  return { count, index, next, previous };
}
