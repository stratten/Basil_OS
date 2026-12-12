import { WindowControlButton } from './WindowControlButton';

export interface WindowPinButtonProps {
  isPinned: boolean;
  onToggle: () => void;
  /** The host header's own control class, which sets size, spacing, hover, and focus styling. */
  className?: string;
}

/** The pin control for a window that can be pinned to its desktop: an outline while the window follows the person across desktops, a solid pin while it stays where it is. The label names the action the next press does, and `aria-pressed` reports the current state. */
export function WindowPinButton({ isPinned, onToggle, className }: WindowPinButtonProps) {
  return (
    <WindowControlButton
      kind="pin"
      label={isPinned ? 'Unpin from this desktop' : 'Pin to this desktop'}
      className={className}
      pressed={isPinned}
      onClick={onToggle}
    />
  );
}
