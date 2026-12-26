import { useEffect, useRef, useState, type ReactNode } from 'react';
import DisclosureSection from '../disclosure/DisclosureSection';
import { fetchAttributeValues, type AttributeValueOption } from './entityGraphApi';
import {
  NO_VALUE_LABEL,
  filterableDefinitions,
  setSelectionCondition,
  toggleSelectionMissing,
  toggleSelectionValue,
  type AttributeFilterSelection,
} from './attributeFilters';
import { conditionKindFor } from './attributeFilterConditions';
import FieldConditionEditor from './FieldConditionEditor';
import FieldValueChoices from './FieldValueChoices';
import type { AttributeDefinition } from './types';
import '../disclosure/disclosure-section.css';
import './attribute-filter-section.css';

type FilterableDefinition = Pick<AttributeDefinition, 'id' | 'key' | 'label' | 'value_type' | 'ui_filterable'>;

export interface AttributeFilterSectionProps {
  /** The fields in scope, such as `attribute_definitions` from a view result. Fields switched off for filtering are left out here. */
  definitions: readonly FilterableDefinition[] | undefined;
  /** Limits the values offered to entities of these types. */
  entityTypes?: readonly string[];
  selections: readonly AttributeFilterSelection[];
  onChange: (next: AttributeFilterSelection[]) => void;
  /** The section's heading. */
  heading?: string;
}

type LoadState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; values: AttributeValueOption[] };

/** A text field with this many distinct values or fewer also offers them to pick from, beside its "contains" rule. Free text with more values than this is only searched. */
const MAX_TEXT_CHOICES = 12;

const YES_NO_OPTIONS: AttributeValueOption[] = [
  { value: 'true', label: 'Yes', count: 0 },
  { value: 'false', label: 'No', count: 0 },
];

/** Whether a field is filtered by looking at the values it holds, which is when they have to be fetched. Numbers and dates are filtered by a rule, and yes/no has only two values. */
function needsValues(valueType: string): boolean {
  return valueType !== 'number' && valueType !== 'date' && valueType !== 'boolean';
}

/** The "Fields" part of a Filters dialog or sidebar: one collapsible group per filterable field, each filtered the way its type is filtered. A number or a date takes a comparison, such as "at least 3" or "older than 60 days". Text takes "contains" and, when it has few values, those values too. Yes/no, a list of choices, and a link to another record are picked from, and a long list is searched instead of listed. Every field also has "No value". */
export default function AttributeFilterSection({ definitions, entityTypes, selections, onChange, heading = 'Fields' }: AttributeFilterSectionProps) {
  const fields = filterableDefinitions(definitions);
  const [loaded, setLoaded] = useState<Record<string, LoadState>>({});
  const requested = useRef(new Set<string>());
  const typesKey = (entityTypes ?? []).join('|');

  // A different set of types changes which values exist, so what was loaded no longer applies.
  useEffect(() => {
    requested.current = new Set();
    setLoaded({});
  }, [typesKey]);

  const load = (key: string) => {
    if (requested.current.has(key)) return;
    requested.current.add(key);
    setLoaded((current) => ({ ...current, [key]: { status: 'loading' } }));
    fetchAttributeValues(key, entityTypes)
      .then((data) => setLoaded((current) => ({ ...current, [key]: { status: 'ready', values: data.values } })))
      .catch(() => {
        requested.current.delete(key);
        setLoaded((current) => ({ ...current, [key]: { status: 'error' } }));
      });
  };

  // A field that already has a choice starts open, so its values are needed before anyone opens it.
  const chosenKeys = fields
    .filter((field) => needsValues(field.value_type) && selections.some((item) => item.key === field.key))
    .map((field) => field.key)
    .join('|');
  useEffect(() => {
    for (const key of chosenKeys.split('|')) {
      if (key) load(key);
    }
    // `load` is stable for a given set of types, which `typesKey` stands for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenKeys, typesKey]);

  if (fields.length === 0) return null;

  return (
    <fieldset className="attribute-filter-section">
      <legend className="attribute-filter-section__legend">{heading}</legend>
      {fields.map((field) => {
        const selection = selections.find((item) => item.key === field.key);
        const pickedCount = (selection?.values.length ?? 0) + (selection?.includeMissing ? 1 : 0) + (selection?.condition ? 1 : 0);
        const fieldRef = { key: field.key, label: field.label };
        const state = loaded[field.key];
        const missingChip = (
          <button
            key="__missing__"
            type="button"
            className={`attribute-filter-chip${selection?.includeMissing ? ' is-on' : ''}`}
            aria-pressed={selection?.includeMissing === true}
            onClick={() => onChange(toggleSelectionMissing(selections, fieldRef))}
          >
            {NO_VALUE_LABEL}
          </button>
        );
        const kind = conditionKindFor(field.value_type);
        return (
          <DisclosureSection
            key={field.key}
            className="attribute-filter-section__field"
            summaryClassName="attribute-filter-section__summary"
            bodyClassName="attribute-filter-section__body"
            defaultOpen={pickedCount > 0}
            onOpenChange={(open) => {
              if (open && needsValues(field.value_type)) load(field.key);
            }}
            summary={
              <>
                {field.label}
                {pickedCount > 0 && <span className="attribute-filter-section__count">{pickedCount} selected</span>}
              </>
            }
          >
            {kind !== null && (
              <div className="attribute-filter-section__rule">
                <FieldConditionEditor
                  label={field.label}
                  kind={kind}
                  condition={selection?.condition}
                  onChange={(condition) => onChange(setSelectionCondition(selections, fieldRef, condition))}
                />
                {kind === 'text' && state?.status === 'ready' && state.values.length > 0 && state.values.length <= MAX_TEXT_CHOICES && (
                  <FieldValueChoices
                    label={field.label}
                    options={state.values}
                    picked={selection?.values ?? []}
                    onToggle={(option) => onChange(toggleSelectionValue(selections, fieldRef, option))}
                  />
                )}
                <div className="attribute-filter-section__chips">{missingChip}</div>
              </div>
            )}
            {kind === null && field.value_type === 'boolean' && (
              <FieldValueChoices
                label={field.label}
                options={YES_NO_OPTIONS.map((option) => ({ ...option, count: 0 }))}
                picked={selection?.values ?? []}
                onToggle={(option) => onChange(toggleSelectionValue(selections, fieldRef, option))}
                trailing={missingChip}
                showCounts={false}
              />
            )}
            {kind === null && field.value_type !== 'boolean' && (
              <ValueBody
                label={field.label}
                state={state}
                onRequest={() => load(field.key)}
                picked={selection?.values ?? []}
                onToggle={(option) => onChange(toggleSelectionValue(selections, fieldRef, option))}
                trailing={missingChip}
              />
            )}
          </DisclosureSection>
        );
      })}
    </fieldset>
  );
}

function ValueBody({
  label,
  state,
  onRequest,
  picked,
  onToggle,
  trailing,
}: {
  label: string;
  state: LoadState | undefined;
  onRequest: () => void;
  picked: AttributeFilterSelection['values'];
  onToggle: (option: { value: string; label: string }) => void;
  trailing: ReactNode;
}) {
  if (state === undefined || state.status === 'loading') return <p className="attribute-filter-section__note">Loading values...</p>;
  if (state.status === 'error') {
    return (
      <p className="attribute-filter-section__note" role="alert">
        Could not load the values for {label}.{' '}
        <button type="button" className="attribute-filter-section__retry" onClick={onRequest}>Try again</button>
      </p>
    );
  }
  return (
    <>
      <FieldValueChoices label={label} options={state.values} picked={picked} onToggle={onToggle} trailing={trailing} />
      {state.values.length === 0 && <p className="attribute-filter-section__note">No item has a value for this field yet.</p>}
    </>
  );
}
