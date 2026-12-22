import { useLayoutEffect, useRef, useState, type RefObject, type TransitionEvent } from 'react';
export interface ExpandableHeightOptions {
  expanded: boolean;
  /** Height of the content when collapsed, measured from the live content element. Capped at the full content height. */
  measureCollapsedHeight: (content: HTMLElement) => number;
  /** Also keep `collapsedHeight` and `overflows` current (re-measured whenever the content resizes or `contentKey` changes). Components that clamp with CSS alone do not need this. */
  trackCollapsedHeight?: boolean;
  /** Decides whether collapsing hides anything, for content whose pixel heights are unreliable for that comparison (item margins and line boxes count toward the full height but not toward a measured item edge). Defaults to comparing the full height with the collapsed height. */
  detectOverflow?: (content: HTMLElement) => boolean;
  /** Changes whenever the content changes in a way that can move the collapsed height. */
  contentKey?: string | number;
  /** For a region whose content is replaced outright by a differently sized layout instead of being clamped (see `AnimatedContentHeight`). Whenever this changes, the frame eases from the height the content was last observed at to its new height. Use it instead of `expanded`, not with it. */
  swapKey?: string | number | boolean;
}

/** The one height animation every region shares: start where the frame is, commit that, then move to the target. Returns the cleanup that cancels the settle fallback. */
function animateFrameHeight(frame: HTMLElement, startHeight: number, targetHeight: number, onSettled: () => void): () => void {
  frame.style.height = `${startHeight}px`;
  // Reading layout commits the starting height so the next assignment transitions instead of jumping.
  void frame.offsetHeight;
  frame.style.height = `${targetHeight}px`;
  const heightMs = heightTransitionMs(frame);
  // transitionend never fires when there is no height transition (reduced motion, or a rule that replaced it), so settle those cases directly.
  if (heightMs <= 0) {
    onSettled();
    return () => undefined;
  }
  let frameId = 0;
  let timer = 0;
  const stop = () => {
    window.cancelAnimationFrame(frameId);
    window.clearTimeout(timer);
    frame.removeEventListener('transitionend', settleOnHeightEnd);
  };
  const settle = () => {
    stop();
    onSettled();
  };
  function settleOnHeightEnd(event: Event) {
    if (event.target === frame && (event as globalThis.TransitionEvent).propertyName === 'height') settle();
  }
  frame.addEventListener('transitionend', settleOnHeightEnd);
  // Chromium also skips transitionend for a height transition that was canceled, never started, or ran while the page was hidden, which would leave the frame pinned at a stale pixel height. Only a running height transition holds the frame; the frame's other transitions (a fade it shares with its container) do not. Where the browser cannot list its animations, the frame waits for transitionend or the transition's own duration instead.
  const canListAnimations = typeof frame.getAnimations === 'function';
  if (canListAnimations) {
    frameId = window.requestAnimationFrame(() => {
      if (!hasRunningHeightTransition(frame)) settle();
    });
  }
  const checkAfter = (delayMs: number) => {
    timer = window.setTimeout(() => {
      if (canListAnimations && hasRunningHeightTransition(frame)) checkAfter(50);
      else settle();
    }, delayMs);
  };
  checkAfter(heightMs + 50);
  return stop;
}

function hasRunningHeightTransition(frame: HTMLElement): boolean {
  return frame.getAnimations().some(animation => (
    (animation as Animation & { transitionProperty?: string }).transitionProperty === 'height' && animation.playState === 'running'
  ));
}

function heightTransitionMs(frame: HTMLElement): number {
  const style = window.getComputedStyle(frame);
  const toMs = (value: string | undefined) => {
    const amount = Number.parseFloat(value ?? '');
    if (!Number.isFinite(amount)) return 0;
    return value!.trim().endsWith('ms') ? amount : amount * 1000;
  };
  const properties = (style.transitionProperty || 'all').split(',').map(property => property.trim());
  const durations = (style.transitionDuration || '0s').split(',');
  const delays = (style.transitionDelay || '0s').split(',');
  return properties.reduce((longest, property, index) => (
    property === 'height' || property === 'all'
      ? Math.max(longest, toMs(durations[index % durations.length]) + toMs(delays[index % delays.length]))
      : longest
  ), 0);
}

export interface ExpandableHeight {
  frameRef: RefObject<HTMLDivElement>;
  contentRef: RefObject<HTMLDivElement>;
  /** True once the content is collapsed and any collapse animation has finished; false while expanding or expanded. */
  collapsed: boolean;
  /** Measured collapsed height in pixels, once known. Only maintained with `trackCollapsedHeight`. */
  collapsedHeight: number | undefined;
  /** Whether collapsing actually hides anything. Only maintained with `trackCollapsedHeight`. */
  overflows: boolean;
  handleTransitionEnd: (event: TransitionEvent<HTMLDivElement>) => void;
}

/**
 * The shared height animation behind every collapsible region (`ExpandableClamp`, `ExpandableList`).
 *
 * The frame's explicit pixel height is what animates, because collapsed content (a line clamp, a hidden tail) cannot be transitioned itself. The collapsed presentation is lifted at the start of an expand and restored only once a collapse has finished, so content is never cut off mid-animation. The duration and easing live in the consumer's CSS on the frame element.
 */
export function useExpandableHeight({
  expanded,
  measureCollapsedHeight,
  trackCollapsedHeight = false,
  detectOverflow,
  contentKey,
  swapKey,
}: ExpandableHeightOptions): ExpandableHeight {
  const frameRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const previousExpanded = useRef(expanded);
  const finishRef = useRef<(() => void) | null>(null);
  const measureRef = useRef(measureCollapsedHeight);
  measureRef.current = measureCollapsedHeight;
  const detectOverflowRef = useRef(detectOverflow);
  detectOverflowRef.current = detectOverflow;
  const [collapsed, setCollapsed] = useState(!expanded);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  const releaseHeightOnCollapseRef = useRef(false);
  const [collapsedHeight, setCollapsedHeight] = useState<number | undefined>(undefined);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    if (previousExpanded.current === expanded) return undefined;
    previousExpanded.current = expanded;
    const frame = frameRef.current;
    const content = contentRef.current;
    if (!frame || !content) {
      setCollapsed(!expanded);
      return undefined;
    }

    // Measured from the live frame so a toggle during a running animation continues from where it currently is.
    const startHeight = frame.offsetHeight;
    // A clipped element still reports its full content height as scrollHeight.
    const fullHeight = content.scrollHeight;
    const measured = measureRef.current(content);
    const clampedHeight = Number.isFinite(measured) ? Math.min(fullHeight, Math.ceil(measured)) : fullHeight;
    const targetHeight = expanded ? fullHeight : clampedHeight;

    const finish = () => {
      finishRef.current = null;
      // A finished collapse keeps its pixel height until the collapsed presentation has been committed (the layout effect below releases it). Releasing it first lets the region spring back to its full height for the frame before React applies the collapsed class, which makes everything below it flash to its old position.
      if (!expanded && !collapsedRef.current) {
        releaseHeightOnCollapseRef.current = true;
        setCollapsed(true);
        return;
      }
      frame.style.height = '';
    };
    finishRef.current = finish;
    releaseHeightOnCollapseRef.current = false;

    if (expanded) setCollapsed(false);
    const cancelSettle = animateFrameHeight(frame, startHeight, targetHeight, () => finishRef.current?.());
    return () => {
      cancelSettle();
      finishRef.current = null;
    };
  }, [expanded]);

  // The second half of a finished collapse: the collapsed presentation is now in the DOM, so the animated pixel height can go.
  useLayoutEffect(() => {
    if (!collapsed || !releaseHeightOnCollapseRef.current) return;
    releaseHeightOnCollapseRef.current = false;
    if (frameRef.current) frameRef.current.style.height = '';
  }, [collapsed]);

  useLayoutEffect(() => {
    if (!trackCollapsedHeight) return undefined;
    const content = contentRef.current;
    if (!content) return undefined;
    const update = () => {
      const full = content.scrollHeight;
      const measured = measureRef.current(content);
      const next = Number.isFinite(measured) ? Math.min(full, Math.ceil(measured)) : full;
      setCollapsedHeight(previous => (previous === next ? previous : next));
      setOverflows(detectOverflowRef.current ? detectOverflowRef.current(content) : full - next > 1);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(content);
    return () => observer.disconnect();
  }, [trackCollapsedHeight, contentKey]);

  // A swapped layout is already in the DOM by the time a layout effect runs, so the old height is the last one the content was observed at.
  const swapEnabled = swapKey !== undefined;
  const previousSwapKey = useRef(swapKey);
  const lastContentHeightRef = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    if (!swapEnabled) return undefined;
    const content = contentRef.current;
    if (!content) return undefined;
    lastContentHeightRef.current = content.offsetHeight;
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      lastContentHeightRef.current = content.offsetHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [swapEnabled]);

  useLayoutEffect(() => {
    if (previousSwapKey.current === swapKey) return undefined;
    previousSwapKey.current = swapKey;
    const frame = frameRef.current;
    const content = contentRef.current;
    if (!frame || !content) return undefined;

    // A swap during a running animation continues from where the frame currently is.
    const startHeight = frame.style.height !== '' ? frame.offsetHeight : lastContentHeightRef.current;
    const targetHeight = content.offsetHeight;
    lastContentHeightRef.current = targetHeight;
    if (startHeight === undefined || startHeight === targetHeight) {
      frame.style.height = '';
      return undefined;
    }

    const finish = () => {
      finishRef.current = null;
      frame.style.height = '';
    };
    finishRef.current = finish;
    const cancelSettle = animateFrameHeight(frame, startHeight, targetHeight, finish);
    return () => {
      cancelSettle();
      finishRef.current = null;
    };
  }, [swapKey]);

  const handleTransitionEnd = (event: TransitionEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.propertyName !== 'height') return;
    finishRef.current?.();
  };

  return { frameRef, contentRef, collapsed, collapsedHeight, overflows, handleTransitionEnd };
}
