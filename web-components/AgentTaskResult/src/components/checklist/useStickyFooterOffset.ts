import { useLayoutEffect, type RefObject } from 'react';

/**
 * Keeps a CSS custom property on `rootRef` equal to the current height of its direct child that matches `regionSelector`, or `0px` while there is none, so something else that sticks to the bottom of the same scrolling area can sit just above that child. The decisions panel pins its staged-answers bar to the foot of the scroll and floats each card's actions directly above it with this.
 *
 * The child can come and go and eases its own height open and closed, so it is looked up again whenever the root's children change and its size is followed as it changes, not read once. The property is removed when the root goes away.
 */
export function useStickyFooterOffset(rootRef: RefObject<HTMLElement | null>, regionSelector: string, property: string, enabled = true): void {
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return undefined;
    let observed: HTMLElement | null = null;
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(apply);

    function apply() {
      root!.style.setProperty(property, `${observed ? observed.offsetHeight : 0}px`);
    }

    function find() {
      const next = root!.querySelector<HTMLElement>(`:scope > ${regionSelector}`);
      if (next !== observed) {
        if (observed) sizes?.unobserve(observed);
        observed = next;
        if (observed) sizes?.observe(observed);
      }
      apply();
    }

    find();
    const children = new MutationObserver(find);
    children.observe(root, { childList: true });
    return () => {
      children.disconnect();
      sizes?.disconnect();
      root.style.removeProperty(property);
    };
  }, [rootRef, regionSelector, property, enabled]);
}
