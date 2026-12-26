/** The kinds of field that are filtered by a rule ("more than 3", "before 2026-12-31", "contains acme") instead of by picking from the values that exist. */
export type ConditionKind = 'number' | 'date' | 'text';

export type ConditionOp =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'contains'
  | 'older_than_days'
  | 'within_days';

/** One rule on a field. `value` is what the user typed or picked, as text, so a half-typed number is never lost. `value2` is the upper end of "between". */
export interface FilterCondition {
  kind: ConditionKind;
  op: ConditionOp;
  value: string;
  value2?: string;
}

export interface ConditionOpChoice {
  op: ConditionOp;
  label: string;
  /** How many inputs the rule needs: one value, two for a range, or a number of days. */
  input: 'one' | 'two' | 'days';
}

const NUMBER_OPS: readonly ConditionOpChoice[] = [
  { op: 'eq', label: 'is', input: 'one' },
  { op: 'neq', label: 'is not', input: 'one' },
  { op: 'gt', label: 'is more than', input: 'one' },
  { op: 'gte', label: 'is at least', input: 'one' },
  { op: 'lt', label: 'is less than', input: 'one' },
  { op: 'lte', label: 'is at most', input: 'one' },
  { op: 'between', label: 'is between', input: 'two' },
];

const DATE_OPS: readonly ConditionOpChoice[] = [
  { op: 'eq', label: 'is on', input: 'one' },
  { op: 'lt', label: 'is before', input: 'one' },
  { op: 'gt', label: 'is after', input: 'one' },
  { op: 'between', label: 'is between', input: 'two' },
  { op: 'within_days', label: 'is within the last', input: 'days' },
  { op: 'older_than_days', label: 'is older than', input: 'days' },
];

const TEXT_OPS: readonly ConditionOpChoice[] = [
  { op: 'contains', label: 'contains', input: 'one' },
  { op: 'eq', label: 'is exactly', input: 'one' },
  { op: 'neq', label: 'is not', input: 'one' },
];

export function conditionKindFor(valueType: string): ConditionKind | null {
  if (valueType === 'number' || valueType === 'date' || valueType === 'text') return valueType;
  return null;
}

export function conditionOpsFor(kind: ConditionKind): readonly ConditionOpChoice[] {
  if (kind === 'number') return NUMBER_OPS;
  if (kind === 'date') return DATE_OPS;
  return TEXT_OPS;
}

export function defaultOpFor(kind: ConditionKind): ConditionOp {
  return conditionOpsFor(kind)[0].op;
}

export function opChoice(kind: ConditionKind, op: ConditionOp): ConditionOpChoice | null {
  return conditionOpsFor(kind).find((choice) => choice.op === op) ?? null;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isDay(text: string): boolean {
  if (!DAY_PATTERN.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text;
}

function isNumber(text: string): boolean {
  return text.trim() !== '' && Number.isFinite(Number(text));
}

function isWholeDays(text: string): boolean {
  return /^\d+$/.test(text.trim()) && Number(text) > 0 && Number(text) <= 36500;
}

function validPart(kind: ConditionKind, input: ConditionOpChoice['input'], text: string | undefined): boolean {
  const value = (text ?? '').trim();
  if (value === '') return false;
  if (input === 'days') return isWholeDays(value);
  if (kind === 'number') return isNumber(value);
  if (kind === 'date') return isDay(value);
  return true;
}

/** The rule ready to use, or null while it is unfinished or wrong (a letter in a number, half a date, a range with one end). A range typed backwards is put the right way round. */
export function normalizeCondition(condition: FilterCondition): FilterCondition | null {
  const choice = opChoice(condition.kind, condition.op);
  if (!choice) return null;
  if (!validPart(condition.kind, choice.input, condition.value)) return null;
  const value = condition.value.trim();
  if (choice.input !== 'two') return { kind: condition.kind, op: condition.op, value };
  if (!validPart(condition.kind, choice.input, condition.value2)) return null;
  const value2 = (condition.value2 ?? '').trim();
  const backwards = condition.kind === 'number' ? Number(value) > Number(value2) : value > value2;
  return backwards ? { kind: condition.kind, op: condition.op, value: value2, value2: value } : { kind: condition.kind, op: condition.op, value, value2 };
}

export function describeCondition(condition: FilterCondition): string {
  const choice = opChoice(condition.kind, condition.op);
  const label = choice?.label ?? condition.op;
  if (condition.op === 'between') return `${label} ${condition.value} and ${condition.value2 ?? ''}`.trim();
  if (condition.op === 'within_days') return `${label} ${condition.value} ${condition.value === '1' ? 'day' : 'days'}`;
  if (condition.op === 'older_than_days') return `${label} ${condition.value} ${condition.value === '1' ? 'day' : 'days'}`;
  if (condition.kind === 'text') return `${label} "${condition.value}"`;
  return `${label} ${condition.value}`;
}

/** The calendar day, in the user's own time zone, as the field's dates are stored (YYYY-MM-DD). */
export function isoDay(moment: Date): string {
  const month = String(moment.getMonth() + 1).padStart(2, '0');
  const day = String(moment.getDate()).padStart(2, '0');
  return `${moment.getFullYear()}-${month}-${day}`;
}

export interface ConditionRequest {
  op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains';
  value: string;
}

/** The comparisons a rule is made of, which every backend filter understands. "Between" is two comparisons that both must hold, and the relative date rules count back from `now` to a calendar day, so they mean the same on every surface. */
export function conditionRequests(condition: FilterCondition, now: Date): ConditionRequest[] {
  const { op, value } = condition;
  if (op === 'between') {
    return [
      { op: 'gte', value },
      { op: 'lte', value: condition.value2 ?? value },
    ];
  }
  if (op === 'within_days' || op === 'older_than_days') {
    const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - Number(value));
    return [{ op: op === 'within_days' ? 'gte' : 'lt', value: isoDay(cutoff) }];
  }
  return [{ op, value }];
}
