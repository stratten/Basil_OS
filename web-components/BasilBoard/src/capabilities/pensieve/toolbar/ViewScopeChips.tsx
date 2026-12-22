import type { ScopeChip } from '../viewScope';
import './view-scope-chips.css';

interface ViewScopeChipsProps {
  chips: ScopeChip[];
  /** The assistant's one-sentence reason for reshaping the view. */
  summary: string | null;
  onRemoveChip: (chip: ScopeChip) => void;
  onUndoAll: () => void;
}

/** Shows what the assistant changed about the view's scope and why, with a way to take each change back. */
export default function ViewScopeChips({ chips, summary, onRemoveChip, onUndoAll }: ViewScopeChipsProps) {
  if (chips.length === 0) return null;
  return (
    <div className="view-scope-chips" role="group" aria-label="Changes Basil made to this view">
      <span className="view-scope-chips__badge">Set by Basil</span>
      {chips.map((chip) => (
        <span key={chip.key} className="view-scope-chips__chip">
          <span className="view-scope-chips__label">{chip.label}</span>
          <button
            type="button"
            className="view-scope-chips__remove"
            aria-label={`Remove filter: ${chip.label}`}
            onClick={() => onRemoveChip(chip)}
          >
            ×
          </button>
        </span>
      ))}
      {summary && <span className="view-scope-chips__why">{`Why: ${summary}`}</span>}
      <button type="button" className="pensieve-btn pensieve-btn--subtle" onClick={onUndoAll}>
        Undo Basil&apos;s changes
      </button>
    </div>
  );
}
