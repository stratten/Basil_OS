interface JumpToLatestButtonProps {
  /** True while the reader is scrolled away from the newest content. The button renders nothing otherwise. */
  visible: boolean;
  onClick: () => void;
  /** What the control is called for screen readers and the tooltip. */
  label?: string;
  className?: string;
}

/** The round down-arrow that floats above the bottom edge of a scrolling stream the reader has scrolled away from; clicking it returns to the newest content. It sits inside a `position: relative` wrapper that also holds the scroll region. Use `NewItemsPill` instead when the number of unseen items is known. */
export default function JumpToLatestButton({ visible, onClick, label = 'Jump to latest', className }: JumpToLatestButtonProps) {
  if (!visible) return null;
  return (
    <button
      type="button"
      className={['basil-jump-to-latest', 'basil-presence-enter', className].filter(Boolean).join(' ')}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 3v9.5" />
        <path d="m3.5 8.5 4.5 4.5 4.5-4.5" />
      </svg>
    </button>
  );
}
