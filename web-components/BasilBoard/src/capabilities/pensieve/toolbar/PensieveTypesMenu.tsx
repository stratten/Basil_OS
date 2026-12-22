import { useRef, useState } from 'react';
import { listEntityTypeDefinitions } from '@shared/graph/entityGraphApi';
import type { EntityTypeDefinition } from '@shared/graph/types';
import { AnchoredPopoverModal } from '@shared/popover/AnchoredPopoverModal';
import { formatGroupLabel } from '../pensieveFormat';
import './pensieve-sort-types.css';

interface PensieveTypesMenuProps {
  /** The types the user chose, or null while the view's own list applies. */
  selected: string[] | null;
  /** The active view's own list of types. */
  viewTypes: string[];
  onChange: (types: string[] | null) => void;
}

interface TypeChoice {
  key: string;
  label: string;
  count: number | null;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

export default function PensieveTypesMenu({ selected, viewTypes, onChange }: PensieveTypesMenuProps) {
  const [open, setOpen] = useState(false);
  const [definitions, setDefinitions] = useState<EntityTypeDefinition[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const effective = selected ?? viewTypes;

  function toggleMenu() {
    const next = !open;
    setOpen(next);
    if (next && definitions === null) {
      setError(null);
      listEntityTypeDefinitions()
        .then((loaded) => setDefinitions(loaded))
        .catch(() => setError('Could not load the item types.'));
    }
  }

  const choices: TypeChoice[] = (definitions ?? []).map((definition) => ({
    key: definition.type_key,
    label: definition.plural_label || definition.label || definition.type_key,
    count: typeof definition.entity_count === 'number' ? definition.entity_count : null,
  }));
  for (const key of effective) {
    if (!choices.some((choice) => choice.key === key)) {
      choices.push({ key, label: formatGroupLabel(key, key), count: null });
    }
  }

  function toggleType(key: string) {
    const included = effective.includes(key);
    if (included && effective.length === 1) return;
    const next = included ? effective.filter((value) => value !== key) : [...effective, key];
    onChange(sameSet(next, viewTypes) ? null : next);
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`pensieve-btn pensieve-btn--subtle${selected ? ' pensieve-btn--active' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Choose which kinds of items this view shows, including ones you defined"
        onClick={toggleMenu}
      >
        {selected ? `Types (${selected.length})` : 'Types'}
      </button>
      <AnchoredPopoverModal
        isOpen={open}
        anchorRef={anchorRef}
        title="Item types"
        subtitle="Show any kind of item. The view's own types are the starting point."
        preferredPlacement="below"
        width={380}
        onClose={() => setOpen(false)}
        footer={(
          <button
            type="button"
            className="basil-modal-button basil-modal-button--quiet"
            disabled={selected === null}
            onClick={() => onChange(null)}
          >
            Use the view's types
          </button>
        )}
      >
        <div className="pensieve-types-menu__chips" role="group" aria-label="Item types">
          {choices.map((choice) => {
            const on = effective.includes(choice.key);
            return (
              <button
                key={choice.key}
                type="button"
                className={`pensieve-btn pensieve-btn--subtle${on ? ' pensieve-btn--active' : ''}`}
                aria-pressed={on}
                onClick={() => toggleType(choice.key)}
              >
                {choice.label}
                {choice.count !== null && <span className="pensieve-types-menu__count">{choice.count}</span>}
              </button>
            );
          })}
        </div>
        {definitions === null && !error && <p className="pensieve-types-menu__status" role="status">Loading item types...</p>}
        {error && <p className="pensieve-types-menu__status" role="alert">{error}</p>}
      </AnchoredPopoverModal>
    </>
  );
}
