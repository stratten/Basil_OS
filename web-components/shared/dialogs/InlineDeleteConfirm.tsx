import type { MouseEvent } from 'react';
import './inline-delete-confirm.css';

export interface InlineDeleteConfirmProps {
  label: string;
  onCancel: () => void;
  onConfirm: () => void;
  busy?: boolean;
  busyLabel?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  layout?: 'inline' | 'stacked';
  ariaLabel?: string;
  className?: string;
  /** Sets `data-flip-key`, so a list that animates its rows (useListReorderAnimation) can follow this confirmation row as the same row, and so the row fades when the confirmed item is removed. */
  flipKey?: string;
}

/** The in-place "Delete this thing?" row: a label with Cancel and a danger Delete, themed only through tokens. Click propagation is stopped so a confirmation inside a selectable row never also selects the row. */
export function InlineDeleteConfirm({
  label,
  onCancel,
  onConfirm,
  busy = false,
  busyLabel = 'Deleting...',
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
  layout = 'inline',
  ariaLabel,
  className,
  flipKey,
}: InlineDeleteConfirmProps) {
  const rootClassName = [
    'inline-delete-confirm',
    layout === 'stacked' ? 'inline-delete-confirm--stacked' : '',
    className ?? '',
  ].filter(Boolean).join(' ');

  const handleCancel = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onCancel();
  };

  const handleConfirm = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onConfirm();
  };

  return (
    <div className={rootClassName} role={ariaLabel ? 'alertdialog' : undefined} aria-label={ariaLabel} data-flip-key={flipKey}>
      <span className="inline-delete-confirm__label">{label}</span>
      <div className="inline-delete-confirm__actions">
        <button type="button" className="inline-delete-confirm__btn" onClick={handleCancel}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className="inline-delete-confirm__btn inline-delete-confirm__btn--danger"
          onClick={handleConfirm}
          disabled={busy}
        >
          {busy ? busyLabel : confirmLabel}
        </button>
      </div>
    </div>
  );
}
