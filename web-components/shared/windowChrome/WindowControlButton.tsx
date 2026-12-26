import { CHEVRON_PATH } from '../icons/Chevron';
import './window-control-button.css';

export type WindowControlKind = 'close' | 'minimize' | 'collapse' | 'pin';

export interface WindowControlButtonProps {
  kind: WindowControlKind;
  label: string;
  onClick: () => void;
  className?: string;
  collapsed?: boolean;
  pressed?: boolean;
  /** True while the control must not act, such as the close button of a dialog that is busy. */
  disabled?: boolean;
  /** Keyboard shortcut that does the same thing, shown in the hover tooltip as `{label} ({shortcutHint})`. Set it only where the shortcut is always active. */
  shortcutHint?: string;
}

/** One circular window-control glyph button (close, minimize, collapse chevron, or pin). The host keeps its own button class for size, spacing, hover, and focus styling; the glyph, circle fill, and chevron rotation are shared. `pressed` adds aria-pressed only when a host asks for it; on the pin it also fills the pin, so a pinned window shows a solid pin and an unpinned one an outline. The pin is opt-in: only a window that can be pinned renders it. The handler is called without arguments. */
export function WindowControlButton({ kind, label, onClick, className, collapsed = false, pressed, disabled, shortcutHint }: WindowControlButtonProps) {
  return (
    <button
      type="button"
      className={className}
      onClick={() => onClick()}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      title={shortcutHint ? `${label} (${shortcutHint})` : undefined}
    >
      <svg width="20" height="20" viewBox="0 0 22 22" aria-hidden="true">
        <circle className="basil-window-control-circle" cx="11" cy="11" r="10" />
        {kind === 'close' ? (
          <>
            <line x1="7.5" y1="7.5" x2="14.5" y2="14.5" stroke="var(--secondary)" strokeWidth="1.6" strokeLinecap="round" />
            <line x1="14.5" y1="7.5" x2="7.5" y2="14.5" stroke="var(--secondary)" strokeWidth="1.6" strokeLinecap="round" />
          </>
        ) : null}
        {kind === 'minimize' ? (
          <line x1="6.5" y1="11" x2="15.5" y2="11" stroke="var(--secondary)" strokeWidth="1.6" strokeLinecap="round" />
        ) : null}
        {kind === 'collapse' ? (
          <g transform="translate(3 3)">
            <path
              className={`basil-window-control-chevron${collapsed ? ' is-collapsed' : ''}`}
              d={CHEVRON_PATH}
              fill="none"
              stroke="var(--secondary)"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        ) : null}
        {kind === 'pin' ? (
          <>
            <path
              className={`basil-window-control-pin${pressed ? ' is-pinned' : ''}`}
              d="M8.6 5.6h4.8l-.5 3.6 1.9 2.4H7.2l1.9-2.4z"
              stroke="var(--secondary)"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
            <line x1="11" y1="11.8" x2="11" y2="16.4" stroke="var(--secondary)" strokeWidth="1.4" strokeLinecap="round" />
          </>
        ) : null}
      </svg>
    </button>
  );
}
