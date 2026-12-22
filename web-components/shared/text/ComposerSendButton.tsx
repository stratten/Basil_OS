import type { ReactNode } from 'react';

interface Props {
  onClick: () => void;
  disabled?: boolean;
  /** The tooltip. The button shows only the paper-plane glyph, so the title is where its meaning is spelled out for sighted users. */
  title: string;
  ariaLabel?: string;
  /** Replaces the paper-plane glyph while the host is busy, for example with a loading dot. */
  children?: ReactNode;
}

/** The send button of the follow-up composer, shared so the voice listening card can match it exactly. */
export default function ComposerSendButton({ onClick, disabled = false, title, ariaLabel = 'Send', children }: Props) {
  return (
    <button
      type="button"
      className="rich-text-composer-send-button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
    >
      {children ?? (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M14.7 1.3a.75.75 0 0 0-.8-.16L1.55 6.2a.75.75 0 0 0 .03 1.4l5.46 1.8 1.8 5.46a.75.75 0 0 0 1.4.03l5.06-12.35a.75.75 0 0 0-.16-.8ZM8.1 8.7 3.9 7.32l8.79-3.6L8.1 8.7Zm.6-.8 4.98-4.98-3.6 8.79L8.7 7.9Z" />
        </svg>
      )}
    </button>
  );
}
