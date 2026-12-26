import { useEffect, useMemo, useState } from 'react';
import TokenizedSelect from '../inputs/TokenizedSelect';
import { Switch } from '../inputs/Switch';
import { searchGraphEntities } from './entityGraphApi';
import { controlText, enumChoices, numberRange, parseControlText } from './attributeValueFormat';
import type { AttributeDefinition } from './types';

export type AttributeCommit =
  | { kind: 'clear' }
  | { kind: 'set'; value: string | number | boolean; valueType: string };

export interface AttributeReferenceLink {
  entity_id: string;
  display_name: string;
}

export interface AttributeValueControlProps {
  definition: AttributeDefinition;
  /** The stored value of a scalar field. Ignored for an entity_ref field, whose value is `link`. */
  value: unknown;
  /** The entity an entity_ref field currently points at. */
  link?: AttributeReferenceLink | null;
  disabled?: boolean;
  onCommit: (commit: AttributeCommit) => void;
  onInvalid: (message: string) => void;
}

const UNSET = '';
const MAX_REFERENCE_OPTIONS = 100;

function EntityRefControl({ definition, link, disabled, onCommit }: Pick<AttributeValueControlProps, 'definition' | 'link' | 'disabled' | 'onCommit'>) {
  const [candidates, setCandidates] = useState<AttributeReferenceLink[] | null>(null);
  const targetType = definition.target_entity_type || null;

  useEffect(() => {
    let canceled = false;
    setCandidates(null);
    searchGraphEntities('', targetType ? [targetType] : undefined, MAX_REFERENCE_OPTIONS)
      .then((entities) => {
        if (!canceled) setCandidates(entities.map((entity) => ({ entity_id: entity.id, display_name: entity.display_name })));
      })
      .catch(() => {
        if (!canceled) setCandidates([]);
      });
    return () => {
      canceled = true;
    };
  }, [targetType]);

  const noRecords = candidates !== null && candidates.length === 0 && !link;
  const options = useMemo(() => {
    const list = [{ value: UNSET, label: noRecords ? `No ${targetType ?? 'matching'} records yet` : 'Unset' }];
    const seen = new Set<string>();
    // The current link is always an option, even when it falls outside the first page of candidates, so the control never shows a blank for a value that is set.
    for (const item of [...(link ? [link] : []), ...(candidates ?? [])]) {
      if (seen.has(item.entity_id)) continue;
      seen.add(item.entity_id);
      list.push({ value: item.entity_id, label: item.display_name });
    }
    return list;
  }, [candidates, link, noRecords, targetType]);

  return (
    <TokenizedSelect
      ariaLabel={definition.label}
      className="shared-graph-select-trigger"
      value={link?.entity_id ?? UNSET}
      options={options}
      disabled={disabled || noRecords}
      title={noRecords ? `There are no ${targetType ?? 'matching'} records to choose from yet.` : undefined}
      onValueChange={(next) => {
        if (next === (link?.entity_id ?? UNSET)) return;
        onCommit(next === UNSET ? { kind: 'clear' } : { kind: 'set', value: next, valueType: 'entity_ref' });
      }}
    />
  );
}

function TextualControl({ definition, value, disabled, onCommit, onInvalid }: Omit<AttributeValueControlProps, 'link'>) {
  const stored = controlText(definition, value);
  const [draft, setDraft] = useState(stored);
  useEffect(() => setDraft(stored), [stored]);

  const isDate = definition.value_type === 'date';
  const isNumber = definition.value_type === 'number';
  const range = numberRange(definition);

  const commit = (text: string) => {
    if (text === stored) return;
    const parsed = parseControlText(definition, text);
    if (parsed.kind === 'invalid') {
      onInvalid(parsed.message);
      setDraft(stored);
      return;
    }
    onCommit(parsed.kind === 'clear' ? { kind: 'clear' } : { kind: 'set', value: parsed.value, valueType: definition.value_type });
  };

  return (
    <input
      type={isDate ? 'date' : isNumber ? 'number' : 'text'}
      className="shared-graph-input"
      aria-label={definition.label}
      min={range?.min}
      max={range?.max}
      step={isNumber ? (range ? 1 : 'any') : undefined}
      value={draft}
      disabled={disabled}
      onChange={(event) => {
        setDraft(event.target.value);
        if (isDate) commit(event.target.value);
      }}
      onBlur={() => {
        if (!isDate) commit(draft);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !isDate) event.currentTarget.blur();
        if (event.key === 'Escape') {
          setDraft(stored);
          event.stopPropagation();
        }
      }}
    />
  );
}

/** The enum's choices with Unset first. A stored value that is no longer in the list is kept as a choice so the control never shows a blank for a value that is set. */
function enumOptions(definition: AttributeDefinition, stored: string) {
  const choices = enumChoices(definition);
  const extra = stored && !choices.some((choice) => choice.value === stored) ? [{ value: stored, label: stored }] : [];
  return [{ value: UNSET, label: 'Unset' }, ...extra, ...choices];
}

/** The editor for one field, chosen by the field's type. */
export default function AttributeValueControl(props: AttributeValueControlProps) {
  const { definition, value, link, disabled, onCommit } = props;
  switch (definition.value_type) {
    case 'entity_ref':
      return <EntityRefControl definition={definition} link={link} disabled={disabled} onCommit={onCommit} />;
    case 'boolean':
      return (
        <Switch
          checked={value === true}
          ariaLabel={definition.label}
          label={value === true ? 'Yes' : 'No'}
          disabled={disabled}
          onChange={(checked) => onCommit({ kind: 'set', value: checked, valueType: 'boolean' })}
        />
      );
    case 'enum':
      return (
        <TokenizedSelect
          ariaLabel={definition.label}
          className="shared-graph-select-trigger"
          value={controlText(definition, value)}
          options={enumOptions(definition, controlText(definition, value))}
          disabled={disabled}
          onValueChange={(next) => {
            if (next === controlText(definition, value)) return;
            onCommit(next === UNSET ? { kind: 'clear' } : { kind: 'set', value: next, valueType: 'enum' });
          }}
        />
      );
    default:
      return <TextualControl definition={definition} value={value} disabled={disabled} onCommit={onCommit} onInvalid={props.onInvalid} />;
  }
}
