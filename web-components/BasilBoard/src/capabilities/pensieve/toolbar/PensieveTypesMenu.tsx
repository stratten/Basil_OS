import { useRef, useState } from 'react';
import { listEntityTypeDefinitions } from '@shared/graph/entityGraphApi';
import type { EntityTypeDefinition } from '@shared/graph/types';
import { AnchoredPopoverModal } from '@shared/popover/AnchoredPopoverModal';
import ToggleChip from '../controls/ToggleChip';
import type { TypeVisibilityMenuProps } from '../useTypeVisibility';
import { formatGroupLabel } from '../pensieveFormat';
import { EntityTypeSwatch } from '../constellation/ConstellationHeaderParts';
import '../list/pensieve-list-parity.css';
import './pensieve-sort-types.css';

interface PensieveTypesMenuProps {
  /** The types the user chose, or null while the view's own list applies. */
  selected: string[] | null;
  /** The active view's own list of types. */
  viewTypes: string[];
  onChange: (types: string[] | null) => void;
  /** The kinds of item drawn as context and which of them are switched off. The second group appears only when this is given and the map draws a kind the view does not list. */
  visibility?: TypeVisibilityMenuProps;
}

interface TypeChoice {
  key: string;
  label: string;
  count: number | null;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

export default function PensieveTypesMenu({ selected, viewTypes, onChange, visibility }: PensieveTypesMenuProps) {
  const [open, setOpen] = useState(false);
  const [definitions, setDefinitions] = useState<EntityTypeDefinition[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const effective = selected ?? viewTypes;
  const hiddenContext = visibility?.hiddenContextTypes ?? [];
  const contextTypes = (visibility?.renderedTypes ?? []).filter((type) => !effective.includes(type));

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
    // A kind that becomes part of the view is no longer context, so it is not left switched off.
    if (!included && hiddenContext.includes(key)) visibility?.onHiddenContextTypesChange(hiddenContext.filter((type) => type !== key));
  }

  function toggleContextType(key: string) {
    visibility?.onHiddenContextTypesChange(hiddenContext.includes(key) ? hiddenContext.filter((type) => type !== key) : [...hiddenContext, key]);
  }

  function resetAll() {
    onChange(null);
    if (hiddenContext.length > 0) visibility?.onHiddenContextTypesChange([]);
  }

  const contextLabel = (key: string) => choices.find((choice) => choice.key === key)?.label ?? formatGroupLabel(key, key);
  const buttonLabel = [selected ? `Types (${selected.length})` : 'Types', hiddenContext.length > 0 ? `${hiddenContext.length} hidden` : null].filter(Boolean).join(' · ');

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`pensieve-btn pensieve-btn--subtle${selected || hiddenContext.length > 0 ? ' pensieve-btn--active' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Choose which kinds of items this view shows, including ones you defined"
        onClick={toggleMenu}
      >
        {buttonLabel}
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
            disabled={selected === null && hiddenContext.length === 0}
            onClick={resetAll}
          >
            Use the view's types
          </button>
        )}
      >
        <h4 className="pensieve-types-menu__heading">In this view</h4>
        <div className="pensieve-types-menu__chips" role="group" aria-label="Item types">
          {choices.map((choice) => {
            const on = effective.includes(choice.key);
            return (
              <ToggleChip key={choice.key} pressed={on} onClick={() => toggleType(choice.key)}>
                <EntityTypeSwatch entityType={choice.key} />
                {choice.label}
                {choice.count !== null && <span className="pensieve-types-menu__count">{choice.count}</span>}
              </ToggleChip>
            );
          })}
        </div>
        {contextTypes.length > 0 && (
          <>
            <h4 className="pensieve-types-menu__heading">Also shown for context</h4>
            <p className="pensieve-types-menu__hint">Drawn because items in this view link to them. Switch a kind off to hide it from the map and lists.</p>
            <div className="pensieve-types-menu__chips" role="group" aria-label="Context types">
              {contextTypes.map((key) => (
                <ToggleChip
                  key={key}
                  pressed={!hiddenContext.includes(key)}
                  aria-label={`${contextLabel(key)}, shown as context`}
                  onClick={() => toggleContextType(key)}
                >
                  <EntityTypeSwatch entityType={key} />
                  {contextLabel(key)}
                </ToggleChip>
              ))}
            </div>
          </>
        )}
        {definitions === null && !error && <p className="pensieve-types-menu__status" role="status">Loading item types...</p>}
        {error && <p className="pensieve-types-menu__status" role="alert">{error}</p>}
      </AnchoredPopoverModal>
    </>
  );
}
