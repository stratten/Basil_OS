import { useEffect, type CSSProperties, type ReactNode } from 'react';
import { useExpandableHeight } from './useExpandableHeight';

/** A collapsed height given in pixels, or in multiples of the content's own font size. */
export type CollapsedExtent = number | { em: number };

interface ExpandableMaxHeightProps {
  expanded: boolean;
  /** How tall the content is while collapsed. */
  collapsedHeight: CollapsedExtent;
  className?: string;
  contentClassName?: string;
  /** Called with whether collapsing hides anything, whenever that changes. Measured while the content is clamped and never during an animation, so a toggle that only shows for long content does not disappear halfway through a collapse. */
  onOverflowChange?: (overflows: boolean) => void;
  /** Decides whether collapsing hides anything, for content whose clipped remainder needs a tolerance. Defaults to comparing the full height with the collapsed height. */
  detectOverflow?: (content: HTMLElement) => boolean;
  /** Changes whenever the content changes in a way that can move its height. */
  contentKey?: string | number;
  children: ReactNode;
}

function collapsedCssLength(extent: CollapsedExtent): string {
  return typeof extent === 'number' ? `${extent}px` : `${extent.em}em`;
}

function measureCollapsed(extent: CollapsedExtent, content: HTMLElement): number {
  if (typeof extent === 'number') return extent;
  return extent.em * Number.parseFloat(window.getComputedStyle(content).fontSize);
}

// Content that is clamped to a fixed height while collapsed (a max-height with the overflow hidden, so it works for Markdown and other block content that a line clamp cannot clamp). The frame's explicit pixel height is what animates, through `useExpandableHeight`, so the clamp is lifted at the start of an expand and restored only once a collapse has finished. The duration and easing live in `expandable-max-height.css`.
export default function ExpandableMaxHeight({ expanded, collapsedHeight, className, contentClassName, onOverflowChange, detectOverflow, contentKey, children }: ExpandableMaxHeightProps) {
  const { frameRef, contentRef, collapsed, overflows, handleTransitionEnd } = useExpandableHeight({
    expanded,
    measureCollapsedHeight: content => measureCollapsed(collapsedHeight, content),
    trackCollapsedHeight: true,
    detectOverflow,
    contentKey: `${typeof collapsedHeight === 'number' ? collapsedHeight : `${collapsedHeight.em}em`}:${contentKey ?? ''}`,
  });

  useEffect(() => {
    onOverflowChange?.(overflows);
  }, [overflows, onOverflowChange]);

  const frameClassName = ['basil-expandable-max-height', className].filter(Boolean).join(' ');
  const innerClassName = ['basil-expandable-max-height__content', collapsed ? 'is-clamped' : '', contentClassName].filter(Boolean).join(' ');
  const style = { '--basil-expandable-max-height-collapsed': collapsedCssLength(collapsedHeight) } as CSSProperties;

  return (
    <div ref={frameRef} className={frameClassName} style={style} onTransitionEnd={handleTransitionEnd}>
      <div ref={contentRef} className={innerClassName}>
        {children}
      </div>
    </div>
  );
}
