import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface ToggleChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'aria-pressed'> {
  /** Whether the option is on. Drives both the active look and `aria-pressed`. */
  pressed: boolean;
  children: ReactNode;
}

/** The one Pensieve toggle button: a small outlined chip that reads as selectable when off and as selected when on. Every on/off chip in the toolbar, filter bar, Types menu, and map controls uses it so their height, outline, and pressed state cannot drift apart. */
export default function ToggleChip({ pressed, className, children, ...rest }: ToggleChipProps) {
  const classes = ['pensieve-btn', 'pensieve-btn--subtle', pressed ? 'pensieve-btn--active' : '', className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <button {...rest} type="button" className={classes} aria-pressed={pressed}>
      {children}
    </button>
  );
}
