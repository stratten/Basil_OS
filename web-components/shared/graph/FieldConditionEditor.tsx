import { useEffect, useRef, useState } from 'react';
import TokenizedSelect from '../inputs/TokenizedSelect';
import { conditionOpsFor, defaultOpFor, normalizeCondition, opChoice, type ConditionKind, type ConditionOp, type FilterCondition } from './attributeFilterConditions';
import './attribute-filter-section.css';

export interface FieldConditionEditorProps {
  /** The field's name, for the accessible names of the controls. */
  label: string;
  kind: ConditionKind;
  /** The rule now in force, or undefined while there is none. */
  condition: FilterCondition | undefined;
  /** Called with what the controls hold. The owner keeps it only when it is a finished rule, and clears the field's rule otherwise. */
  onChange: (condition: FilterCondition) => void;
}

const INPUT_TYPE: Record<ConditionKind, string> = { number: 'number', date: 'date', text: 'text' };

/** The controls for a rule on a number, date, or text field: a choice of comparison and the value or values it needs. A number or text value is applied when the box loses focus or Enter is pressed, so a half-typed number never narrows the view. A date is applied as soon as it is picked. */
export default function FieldConditionEditor({ label, kind, condition, onChange }: FieldConditionEditorProps) {
  const [op, setOp] = useState<ConditionOp>(condition?.op ?? defaultOpFor(kind));
  const [value, setValue] = useState(condition?.value ?? '');
  const [value2, setValue2] = useState(condition?.value2 ?? '');

  // Whether the last thing this editor handed over was a finished rule. When the rule comes back empty after an unfinished edit, the boxes keep what was typed. When it comes back empty after the owner cleared it (a chip removed, the filters cleared), the boxes empty too. A finished rule that comes back tidied (a range put the right way round) replaces what the boxes hold.
  const handedOverRule = useRef(condition !== undefined);
  useEffect(() => {
    if (condition) {
      handedOverRule.current = true;
      setOp(condition.op);
      setValue(condition.value);
      setValue2(condition.value2 ?? '');
    } else if (handedOverRule.current) {
      handedOverRule.current = false;
      setValue('');
      setValue2('');
    }
  }, [condition]);

  const choice = opChoice(kind, op);
  const input = choice?.input ?? 'one';
  const apply = (next: { op?: ConditionOp; value?: string; value2?: string }) => {
    const nextOp = next.op ?? op;
    const handOver: FilterCondition = { kind, op: nextOp, value: next.value ?? value, ...(nextOp === 'between' ? { value2: next.value2 ?? value2 } : {}) };
    // The owner clears the field's rule when this is unfinished, so remember that the rule it holds is about to go.
    if (normalizeCondition(handOver) === null) handedOverRule.current = false;
    onChange(handOver);
  };
  const commitOnEnter = (event: { key: string; currentTarget: HTMLInputElement }) => {
    if (event.key === 'Enter') event.currentTarget.blur();
  };
  const inputType = input === 'days' ? 'number' : INPUT_TYPE[kind];
  const sharedProps = {
    className: 'attribute-filter-input',
    type: inputType,
    min: input === 'days' ? 1 : undefined,
    step: input === 'days' ? 1 : kind === 'number' ? 'any' : undefined,
    onKeyDown: commitOnEnter,
  } as const;
  const isDate = kind === 'date' && input !== 'days';

  return (
    <div className="attribute-filter-condition">
      <TokenizedSelect
        ariaLabel={`${label} comparison`}
        className="attribute-filter-op"
        value={op}
        options={conditionOpsFor(kind).map((entry) => ({ value: entry.op, label: entry.label }))}
        onValueChange={(next) => {
          setOp(next);
          apply({ op: next });
        }}
      />
      <input
        {...sharedProps}
        aria-label={input === 'two' ? `${label} from` : input === 'days' ? `${label} number of days` : `${label} value`}
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          if (isDate) apply({ value: event.target.value });
        }}
        onBlur={() => {
          if (!isDate) apply({});
        }}
      />
      {input === 'two' && (
        <>
          <span className="attribute-filter-condition__joiner">and</span>
          <input
            {...sharedProps}
            aria-label={`${label} to`}
            value={value2}
            onChange={(event) => {
              setValue2(event.target.value);
              if (isDate) apply({ value2: event.target.value });
            }}
            onBlur={() => {
              if (!isDate) apply({});
            }}
          />
        </>
      )}
      {input === 'days' && <span className="attribute-filter-condition__joiner">days</span>}
    </div>
  );
}
