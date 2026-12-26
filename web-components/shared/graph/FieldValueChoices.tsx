import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { AttributeValueOption } from './entityGraphApi';
import type { AttributeFilterValue } from './attributeFilters';
import './attribute-filter-section.css';

/** Up to this many values are all shown as chips. More than this, the few most recent or most used are chips and the rest are found by searching. */
export const MAX_CHIP_VALUES = 8;
/** How many shortcut chips a long list gets. */
export const SHORTCUT_CHIPS = 5;
const MAX_RESULTS = 40;

export interface FieldValueChoicesProps {
  /** The field's name, for the accessible names and the search box. */
  label: string;
  options: readonly AttributeValueOption[];
  /** What is picked now. Kept with their labels so a pick outside the shortcuts still shows. */
  picked: readonly AttributeFilterValue[];
  onToggle: (option: { value: string; label: string }) => void;
  /** The "No value" chip, or nothing. It sits with the value chips so it reads as one more choice. */
  trailing?: ReactNode;
  /** Whether a chip says how many items hold its value. Off for a field whose values are not counted, such as yes and no. */
  showCounts?: boolean;
}

function newestFirst(a: AttributeValueOption, b: AttributeValueOption): number {
  const aTime = a.recent_at ?? '';
  const bTime = b.recent_at ?? '';
  if (aTime !== bTime) return aTime < bTime ? 1 : -1;
  return b.count - a.count || a.label.localeCompare(b.label);
}

/** Values to filter on for a field whose values are a set of things: every value as a chip when there are few, and when there are many, the few most recently active (or most used) as chips plus a search box that finds the rest. */
export default function FieldValueChoices({ label, options, picked, onToggle, trailing, showCounts = true }: FieldValueChoicesProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const pickedIds = useMemo(() => new Set(picked.map((item) => item.value)), [picked]);
  const many = options.length > MAX_CHIP_VALUES;

  const chips = useMemo(() => {
    if (!many) return options.map((option) => ({ value: String(option.value), label: option.label, count: option.count as number | null }));
    const shortcuts = [...options].sort(newestFirst).slice(0, SHORTCUT_CHIPS);
    const shown = new Map<string, { value: string; label: string; count: number | null }>();
    // What is picked comes first, so it can be switched off however it was found.
    for (const item of picked) {
      const known = options.find((option) => String(option.value) === item.value);
      shown.set(item.value, { value: item.value, label: item.label, count: known ? known.count : null });
    }
    for (const option of shortcuts) {
      if (!shown.has(String(option.value))) shown.set(String(option.value), { value: String(option.value), label: option.label, count: option.count });
    }
    return [...shown.values()];
  }, [many, options, picked]);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const found = options.filter((option) => !pickedIds.has(String(option.value)) && (needle === '' || option.label.toLowerCase().includes(needle)));
    return needle === '' ? [...found].sort(newestFirst) : found;
  }, [options, pickedIds, query]);
  const results = matches.slice(0, MAX_RESULTS);

  const choose = (option: AttributeValueOption) => {
    onToggle({ value: String(option.value), label: option.label });
    setQuery('');
    setOpen(false);
    setActive(0);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setActive((index) => Math.min(index + 1, Math.max(results.length - 1, 0)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((index) => Math.max(index - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const option = results[active];
      if (option) choose(option);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };

  const listId = `attribute-filter-results-${label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div className="attribute-filter-choices">
      <div className="attribute-filter-section__chips" role="group" aria-label={label}>
        {chips.map((chip) => {
          const on = pickedIds.has(chip.value);
          return (
            <button key={chip.value} type="button" className={`attribute-filter-chip${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => onToggle({ value: chip.value, label: chip.label })}>
              {chip.count === null || !showCounts ? chip.label : `${chip.label} (${chip.count})`}
            </button>
          );
        })}
        {trailing}
      </div>
      {many && (
        <div className="attribute-filter-search">
          <input
            type="text"
            role="combobox"
            aria-label={`Search ${label}`}
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && results[active] ? `${listId}-${active}` : undefined}
            className="attribute-filter-input attribute-filter-search__input"
            placeholder={`Search ${options.length} values...`}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => setOpen(false)}
            onKeyDown={onKeyDown}
          />
          {open && (
            // Pressing a result must not take focus from the box first, or the list would close before the press lands.
            <ul id={listId} role="listbox" aria-label={`${label} matches`} className="attribute-filter-search__list" onMouseDown={(event) => event.preventDefault()}>
              {results.length === 0 && <li className="attribute-filter-search__empty" role="presentation">{query.trim() ? 'Nothing matches.' : 'Everything is already picked.'}</li>}
              {results.map((option, index) => (
                <li key={String(option.value)} id={`${listId}-${index}`} role="option" aria-selected={index === active} className={`attribute-filter-search__option${index === active ? ' is-active' : ''}`} onClick={() => choose(option)}>
                  <span className="attribute-filter-search__label">{option.label}</span>
                  <span className="attribute-filter-search__count">{option.count}</span>
                </li>
              ))}
              {matches.length > results.length && <li className="attribute-filter-search__empty" role="presentation">{matches.length - results.length} more. Keep typing to narrow it down.</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
