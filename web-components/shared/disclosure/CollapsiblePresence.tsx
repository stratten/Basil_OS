import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import CollapsibleRegion from './CollapsibleRegion';

interface CollapsiblePresenceProps {
  visible: boolean;
  className?: string;
  id?: string;
  children: ReactNode;
}

/**
 * Something that comes and goes, such as a bar that shows only while something is staged or a panel that shows only while something is waiting, and eases its height and opacity as it does, so whatever sits below it slides instead of jumping. It is `CollapsibleRegion` plus the part that region does not do: it mounts the content when `visible` turns true and opens it from nothing, and when `visible` turns false it keeps showing what was last visible while the region closes, and unmounts only once it is closed.
 *
 * The content shown while closing is the children from the last render in which `visible` was true, so it never flashes empty or half-updated. It is inert while closing. Nothing is animated for a region that is already visible on its first render, and reduced motion removes the transition, so the region opens and closes at once.
 *
 * Spacing that belongs to the region must be padding on `.basil-collapsible-region__content`, not a margin on the child: a margin collapses out of the content box, so it is missed by the height measurement and snaps in when the region finishes.
 */
export default function CollapsiblePresence({ visible, className, id, children }: CollapsiblePresenceProps) {
  const retained = useRef(children);
  if (visible) retained.current = children;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const [mounted, setMounted] = useState(visible);
  const [expanded, setExpanded] = useState(visible);

  // A newly visible region is first mounted collapsed and only then opened, so the region has a height of nothing to open from. Both steps run before the browser paints.
  useLayoutEffect(() => {
    if (visible && !mounted) {
      setMounted(true);
      return;
    }
    setExpanded(visible);
  }, [visible, mounted]);

  if (!mounted) return null;

  return (
    <CollapsibleRegion
      expanded={expanded}
      id={id}
      className={['basil-collapsible-region--fade', className].filter(Boolean).join(' ')}
      onCollapsed={() => {
        // The region also reports being collapsed when it first mounts, before it opens. That one must not unmount it.
        if (!visibleRef.current) setMounted(false);
      }}
    >
      {retained.current}
    </CollapsibleRegion>
  );
}
