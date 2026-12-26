import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import './icon-button.css';

export type IconButtonSize = 'sm' | 'md';

export interface IconButtonClassOptions {
  size?: IconButtonSize;
  active?: boolean;
  danger?: boolean;
  className?: string;
}

/** The class string for an icon button, for call sites that build their own button element. Prefer `IconButton`. */
export function iconButtonClassName({ size = 'md', active = false, danger = false, className }: IconButtonClassOptions = {}): string {
  return ['basil-icon-btn', `basil-icon-btn--${size}`, active ? 'basil-icon-btn--active' : '', danger ? 'basil-icon-btn--danger' : '', className ?? '']
    .filter(Boolean)
    .join(' ');
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'title' | 'aria-label'> {
  /** What the button does, read by screen readers. Required because the button has no visible text. */
  ariaLabel: string;
  /** Text shown immediately on hover or focus. Defaults to nothing. */
  tooltip?: string;
  size?: IconButtonSize;
  /** The option the button controls is on. Also sets `aria-pressed`, unless `aria-expanded` is given. */
  active?: boolean;
  danger?: boolean;
  children: ReactNode;
}

/** The one square icon button: an outlined 26px (`md`) or 24px (`sm`) button with an instant tooltip, an active state, and a danger state. */
const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { ariaLabel, tooltip, size = 'md', active, danger = false, className, children, ...rest },
  ref,
) {
  const pressedProps = active === undefined || rest['aria-expanded'] !== undefined ? {} : { 'aria-pressed': active };
  return (
    <button
      {...rest}
      {...pressedProps}
      ref={ref}
      type="button"
      className={iconButtonClassName({ size, active: Boolean(active), danger, className })}
      aria-label={ariaLabel}
      title={tooltip}
      data-tooltip-instant={tooltip ? '' : undefined}
    >
      {children}
    </button>
  );
});

export default IconButton;
