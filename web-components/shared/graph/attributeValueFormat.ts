import type { AttributeDefinition, GraphAttribute } from './types';

/** Keys whose values also drive the work-state numbers the map and lists rank by. They keep the option lists and ranges the older editor offered. */
const PRIORITY_VALUES = ['low', 'normal', 'high', 'urgent'];
const SEVERITY_VALUES = ['low', 'medium', 'high', 'critical'];

export interface SelectChoice {
  value: string;
  label: string;
}

export function capitalizeChoice(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

/** The choices for an enum field. Priority and severity use their fixed scales even when the stored definition lists none. */
export function enumChoices(definition: AttributeDefinition): SelectChoice[] {
  const values =
    definition.key === 'priority' ? PRIORITY_VALUES
    : definition.key === 'severity' ? SEVERITY_VALUES
    : (definition.enum_values ?? []);
  return values.map((value) => ({ value, label: capitalizeChoice(value) }));
}

/** The range a number field accepts, or null for no limit. Effort is a size from 1 to 10. */
export function numberRange(definition: AttributeDefinition): { min: number; max: number } | null {
  return definition.key === 'effort' ? { min: 1, max: 10 } : null;
}

/** Whether the sidebar editors offer this field. JSON values have no sensible control, so they are only shown. */
export function isEditableDefinition(definition: AttributeDefinition): boolean {
  return definition.ui_editable !== false && definition.value_type !== 'json';
}

export function activeAttribute(attributes: GraphAttribute[], key: string): GraphAttribute | undefined {
  return attributes.find((attribute) => attribute.attr_key === key && attribute.state === 'active');
}

export function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

/** The text a control shows for a stored value. A date keeps only its calendar day, which is what a date input takes. */
export function controlText(definition: AttributeDefinition, value: unknown): string {
  if (isEmptyValue(value)) return '';
  if (definition.value_type === 'date') return String(value).slice(0, 10);
  return String(value);
}

export type ParsedControlValue =
  | { kind: 'clear' }
  | { kind: 'invalid'; message: string }
  | { kind: 'set'; value: string | number | boolean };

/** Turns what the owner typed into the value to store. Empty text clears the field, and a number outside the field's range is refused with a reason instead of being clipped. */
export function parseControlText(definition: AttributeDefinition, text: string): ParsedControlValue {
  const trimmed = text.trim();
  if (!trimmed) return { kind: 'clear' };
  if (definition.value_type === 'number') {
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return { kind: 'invalid', message: `${definition.label} must be a number.` };
    const range = numberRange(definition);
    if (range && (parsed < range.min || parsed > range.max)) {
      return { kind: 'invalid', message: `${definition.label} must be between ${range.min} and ${range.max}.` };
    }
    return { kind: 'set', value: parsed };
  }
  return { kind: 'set', value: trimmed };
}

/** One line for the read-only list of values that have no editor. */
export function displayValue(value: unknown): string {
  if (isEmptyValue(value)) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
