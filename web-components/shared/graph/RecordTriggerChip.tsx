import { forwardRef, type ReactNode } from 'react';
import './entity-graph-panel.css';

export interface RecordTriggerChipProps {
  /** The glyph drawn before the count. */
  icon: ReactNode;
  /** The number shown beside the glyph; nothing is shown at zero. */
  count: number;
  /** Draws the small notice dot, used for items waiting on review. */
  flagged?: boolean;
  /** Tooltip and accessible name. */
  label: string;
  /** Marks a popup the chip opens, so assistive technology announces it. */
  haspopup?: 'dialog';
  expanded?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

/**
 * The compact icon-and-count chip that sits in a record header and opens a detail surface. It owns only the look, so the linked-work chip and the attributes chip stay identical.
 */
const RecordTriggerChip = forwardRef<HTMLButtonElement, RecordTriggerChipProps>(function RecordTriggerChip(
  { icon, count, flagged = false, label, haspopup = 'dialog', expanded = false, disabled = false, onClick },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      className={`shared-graph-trigger-chip${count > 0 ? ' shared-graph-trigger-chip--active' : ''}`}
      disabled={disabled}
      title={label}
      aria-label={label}
      aria-haspopup={haspopup}
      aria-expanded={expanded}
      onClick={onClick}
    >
      {icon}
      {count > 0 && <span className="shared-graph-trigger-chip__count">{count}</span>}
      {flagged && <span className="shared-graph-trigger-chip__dot" aria-hidden="true" />}
    </button>
  );
});

export default RecordTriggerChip;
