import { removeUserFilterChip, userFilterChips } from '../userFilterChips';
import { EMPTY_USER_CONTROLS, type UserViewControls } from '../viewFilters';
import './view-scope-chips.css';

interface UserFilterChipsProps {
  controls: UserViewControls;
  /** Called with the controls after the user removes a chip or clears everything. */
  onChange: (next: UserViewControls) => void;
  onEdit: () => void;
}

/** The filters and highlights the user chose in the Filters dialog, each removable. The look matches the row that shows what Basil changed. */
export default function UserFilterChips({ controls, onChange, onEdit }: UserFilterChipsProps) {
  const chips = userFilterChips(controls);
  if (chips.length === 0) return null;
  return (
    <div className="view-scope-chips" role="group" aria-label="Your filters and highlights">
      <span className="view-scope-chips__badge">Your filters</span>
      {chips.map((chip) => (
        <span key={chip.id} className="view-scope-chips__chip">
          <span className="view-scope-chips__label" title={chip.label}>{chip.label}</span>
          <button
            type="button"
            className="view-scope-chips__remove"
            aria-label={`Remove ${chip.label}`}
            onClick={() => onChange(removeUserFilterChip(controls, chip.id))}
          >
            ×
          </button>
        </span>
      ))}
      <button type="button" className="pensieve-btn pensieve-btn--subtle" onClick={onEdit}>
        Edit filters
      </button>
      <button type="button" className="pensieve-btn pensieve-btn--subtle" onClick={() => onChange(EMPTY_USER_CONTROLS)}>
        Clear all
      </button>
    </div>
  );
}
