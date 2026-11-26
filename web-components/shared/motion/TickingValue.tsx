import { useEffect, useRef, type ReactNode } from 'react';

interface TickingValueProps {
  /** What the text stands for. The text rises in and fades in again whenever this changes, never for the first value shown. */
  value: string | number;
  className?: string;
  /** Hides the text from assistive technology, for a figure that only repeats what is said elsewhere. */
  ariaHidden?: boolean;
  children?: ReactNode;
}

/** A number or short label that ticks over when it changes, so a count going from 3 to 2 is seen to change instead of silently becoming a different digit. The element is replaced when the value changes, and the animation is the `.basil-ticked` rule in `presence-motion.css`, which honors reduced motion. The element needs a box for the rise to show, which a flex or grid item or an inline-block already has. */
export default function TickingValue({ value, className, ariaHidden, children }: TickingValueProps) {
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
  }, []);
  return (
    <span key={String(value)} className={[className, shown.current ? 'basil-ticked' : ''].filter(Boolean).join(' ')} aria-hidden={ariaHidden ? true : undefined}>
      {children ?? value}
    </span>
  );
}
