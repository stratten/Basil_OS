import TokenizedSelect, { type TokenizedSelectOption } from '@shared/inputs/TokenizedSelect';
import type { SortableField } from '../pensieveApi';
import { defaultDirectionFor, directionLabels, type SortDirection } from '../viewExtras';
import './pensieve-sort-types.css';

const VIEW_ORDER = '__view_order__';

interface PensieveSortControlProps {
  /** The fields the items in view can be ordered by. Nothing renders until there is at least one. */
  fields: readonly SortableField[] | undefined;
  /** The key the result is ordered by now, or null for the view's own order. */
  sortBy: string | null;
  sortDir: SortDirection;
  onChange: (sortBy: string | null, sortDir: SortDirection) => void;
}

export default function PensieveSortControl({ fields, sortBy, sortDir, onChange }: PensieveSortControlProps) {
  if (!fields || fields.length === 0) return null;
  const current = fields.find((field) => field.key === sortBy) ?? null;
  const options: TokenizedSelectOption<string>[] = [
    { value: VIEW_ORDER, label: 'View order' },
    ...fields.map((field) => ({ value: field.key, label: field.label })),
  ];
  const labels = directionLabels(current?.value_type ?? 'text');
  const otherDirection: SortDirection = sortDir === 'asc' ? 'desc' : 'asc';

  return (
    <div className="pensieve-sort-control" role="group" aria-label="Sort">
      <span className="pensieve-sort-control__label">Sort</span>
      <TokenizedSelect
        ariaLabel="Sort by"
        className="pensieve-sort-control__select"
        menuClassName="pensieve-sort-control__menu"
        value={current ? current.key : VIEW_ORDER}
        options={options}
        onValueChange={(value) => {
          if (value === VIEW_ORDER) {
            onChange(null, 'desc');
            return;
          }
          const field = fields.find((candidate) => candidate.key === value);
          if (field) onChange(field.key, defaultDirectionFor(field));
        }}
      />
      {current && (
        <button
          type="button"
          className="pensieve-btn pensieve-btn--subtle"
          title={`Switch to ${labels[otherDirection]}`}
          onClick={() => onChange(current.key, otherDirection)}
        >
          {labels[sortDir]}
        </button>
      )}
    </div>
  );
}
