import { useLayoutEffect, useRef, type RefObject } from 'react';
import { LIST_ITEM_KEY_ATTRIBUTE } from '@shared/motion/useListReorderAnimation';
import { prefersReducedMotion } from '@shared/motion/reducedMotion';
import type { GraphViewNode } from '../pensieveApi';

const FLASH_MS = 900;
const FLASH_TINT_PERCENT = 16;

/** The parts of a node an agent changes as it works; a change to any of them flashes the item. */
export function nodeStateSignature(node: GraphViewNode): string {
  return `${node.work_state ?? ''}|${node.waiting_on_user ? 1 : 0}|${node.pending_agent_action ? 1 : 0}|${node.decision_staged ? 1 : 0}`;
}

/**
 * Briefly tints each item in `containerRef` whose state signature changed since the last render, so a checklist item an agent finishes visibly settles into its new state instead of silently changing text. Items are found by `data-flip-key`, the same marker the reorder animation uses. Nothing flashes on the first render, for new items, or under reduced motion.
 */
export function useStateChangeFlash(containerRef: RefObject<HTMLElement | null>, signatures: ReadonlyArray<readonly [string, string]>): void {
  const previous = useRef<Map<string, string> | null>(null);

  useLayoutEffect(() => {
    const before = previous.current;
    const now = new Map(signatures);
    previous.current = now;
    const container = containerRef.current;
    if (!before || !container || prefersReducedMotion()) return;
    const changed = new Set<string>();
    for (const [key, signature] of now) {
      const prior = before.get(key);
      if (prior !== undefined && prior !== signature) changed.add(key);
    }
    if (changed.size === 0) return;
    // Keyframes get resolved colors, because WebKit does not reliably resolve custom properties inside them.
    const primary = getComputedStyle(container).getPropertyValue('--primary').trim();
    if (!primary) return;
    for (const item of Array.from(container.querySelectorAll<HTMLElement>(`[${LIST_ITEM_KEY_ATTRIBUTE}]`))) {
      if (!changed.has(item.getAttribute(LIST_ITEM_KEY_ATTRIBUTE) ?? '') || typeof item.animate !== 'function') continue;
      const settled = getComputedStyle(item).backgroundColor;
      item.animate(
        [{ backgroundColor: `color-mix(in srgb, ${primary} ${FLASH_TINT_PERCENT}%, ${settled})` }, { backgroundColor: settled }],
        { duration: FLASH_MS, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
      );
    }
  });
}
