import type { ReactNode } from 'react';
import { useExpandableHeight } from './useExpandableHeight';

interface AnimatedContentHeightProps {
  /** Changes whenever the content is swapped for a differently sized presentation (a folded card and its opened form). The new content is in the DOM in the same commit, and the frame eases from the old height to the new one. */
  changeKey: string | number | boolean;
  className?: string;
  children: ReactNode;
}

/**
 * A frame for content that is replaced outright by a layout of a different height, where `CollapsibleRegion` cannot be used because nothing is hidden. It is the swap case of `useExpandableHeight`, the same height animation every collapsible region uses; the duration and easing are `collapsible-region.css`'s. The new content mounts immediately, so anything that looks for an element inside it (a jump from the run map, a search hit) finds it in the same commit, and the frame only clips it while the height catches up.
 */
export default function AnimatedContentHeight({ changeKey, className, children }: AnimatedContentHeightProps) {
  const { frameRef, contentRef, handleTransitionEnd } = useExpandableHeight({
    expanded: true,
    measureCollapsedHeight: () => 0,
    swapKey: changeKey,
  });

  const frameClassName = ['basil-collapsible-region', className].filter(Boolean).join(' ');
  return (
    <div ref={frameRef} className={frameClassName} onTransitionEnd={handleTransitionEnd}>
      <div ref={contentRef} className="basil-collapsible-region__content">
        {children}
      </div>
    </div>
  );
}
