import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AnchoredPopoverModal } from '@shared/popover/AnchoredPopoverModal';
import { formatEntityType } from '../pensieveFormat';
import type { ConstellationHubCandidate } from './ConstellationMapControls';

/** More rows than this make the list slow to scan and heavy to render; the search box narrows it instead. */
const MAX_VISIBLE_ROWS = 150;

export interface ConstellationCenterPickerProps {
  hubCandidates: readonly ConstellationHubCandidate[];
  /** The item the map is currently centered on, when it is among the candidates. */
  centerId: string | null;
  onCenterOn: (hub: ConstellationHubCandidate) => void;
}

interface TypeChip {
  entityType: string;
  label: string;
  count: number;
}

function matchesQuery(hub: ConstellationHubCandidate, query: string): boolean {
  if (!query) return true;
  const haystack = `${hub.displayName} ${formatEntityType(hub.entityType)}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

export default function ConstellationCenterPicker({ hubCandidates, centerId, onCenterOn }: ConstellationCenterPickerProps) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<string | null>(null);

  const current = useMemo(() => hubCandidates.find((hub) => hub.id === centerId) ?? null, [hubCandidates, centerId]);

  const chips = useMemo<TypeChip[]>(() => {
    const counts = new Map<string, number>();
    for (const hub of hubCandidates) counts.set(hub.entityType, (counts.get(hub.entityType) ?? 0) + 1);
    return [...counts.entries()]
      .map(([entityType, count]) => ({ entityType, label: formatEntityType(entityType), count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [hubCandidates]);

  const matches = useMemo(
    () =>
      hubCandidates
        .filter((hub) => (typeFilter === null || hub.entityType === typeFilter) && matchesQuery(hub, query))
        .sort((a, b) => b.degree - a.degree || a.displayName.localeCompare(b.displayName)),
    [hubCandidates, query, typeFilter],
  );
  const visible = matches.slice(0, MAX_VISIBLE_ROWS);

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  const choose = (hub: ConstellationHubCandidate) => {
    setOpen(false);
    onCenterOn(hub);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && visible[0]) {
      event.preventDefault();
      choose(visible[0]);
    }
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`pensieve-btn constellation-center-trigger${open ? ' pensieve-btn--active' : ''}`}
        aria-label="Center on"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Re-center the map on one item and the work linked to it"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="constellation-center-trigger__label">Center on</span>
        <span className="constellation-center-trigger__value">{current ? current.displayName : 'Choose an item'}</span>
      </button>
      <AnchoredPopoverModal
        isOpen={open}
        anchorRef={anchorRef}
        title="Center on"
        subtitle={`${hubCandidates.length} ${hubCandidates.length === 1 ? 'item' : 'items'} in this view`}
        preferredPlacement="below"
        width={380}
        onClose={() => setOpen(false)}
        className="constellation-center-popover"
      >
        <div className="constellation-center-picker">
          <input
            ref={searchRef}
            type="search"
            className="constellation-center-picker__search"
            aria-label="Search items to center on"
            placeholder="Search by name or type"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleSearchKeyDown}
          />
          {chips.length > 1 && (
            <div className="constellation-center-picker__chips" role="group" aria-label="Filter by type">
              <button
                type="button"
                className={`constellation-center-picker__chip${typeFilter === null ? ' is-active' : ''}`}
                aria-pressed={typeFilter === null}
                onClick={() => setTypeFilter(null)}
              >
                All
              </button>
              {chips.map((chip) => (
                <button
                  key={chip.entityType}
                  type="button"
                  className={`constellation-center-picker__chip${typeFilter === chip.entityType ? ' is-active' : ''}`}
                  aria-pressed={typeFilter === chip.entityType}
                  onClick={() => setTypeFilter(typeFilter === chip.entityType ? null : chip.entityType)}
                >
                  {chip.label} ({chip.count})
                </button>
              ))}
            </div>
          )}
          {visible.length === 0 ? (
            <p className="constellation-center-picker__empty" role="status">No items match.</p>
          ) : (
            <ul className="constellation-center-picker__list" role="listbox" aria-label="Items to center on">
              {visible.map((hub) => (
                <li key={hub.id} role="presentation">
                  <button
                    type="button"
                    role="option"
                    aria-selected={hub.id === centerId}
                    aria-label={hub.displayName}
                    className={`constellation-center-picker__row${hub.id === centerId ? ' is-selected' : ''}`}
                    title={`${hub.displayName} — ${hub.degree} ${hub.degree === 1 ? 'link' : 'links'} in this view`}
                    onClick={() => choose(hub)}
                  >
                    <span className="constellation-center-picker__name">{hub.displayName}</span>
                    <span className="constellation-center-picker__meta">{formatEntityType(hub.entityType)}</span>
                    <span className="constellation-center-picker__degree" aria-hidden="true">{hub.degree}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {matches.length > visible.length && (
            <p className="constellation-center-picker__more" role="status">
              Showing the {visible.length} most linked of {matches.length}. Type to narrow the list.
            </p>
          )}
        </div>
      </AnchoredPopoverModal>
    </>
  );
}
