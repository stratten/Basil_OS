import type { GraphViewFieldFilter } from './pensieveApi';

/** What a field condition looks at on one item. A node on the map supplies these from its own fields. */
export interface FieldFilterSubject {
  displayName: string;
  lastActivityMs?: number | null;
  createdMs?: number | null;
  priorityNum?: number | null;
  severityNum?: number | null;
  effortNum?: number | null;
  dueAt?: string | null;
  attributes?: Record<string, unknown>;
}

export const FIELD_FILTER_LABELS: Record<string, string> = {
  activity: 'Last activity',
  created: 'Created',
  name: 'Name',
  priority: 'Priority',
  severity: 'Severity',
  effort: 'Effort',
  due: 'Due date',
};

const DAY_MS = 86_400_000;
const ATTRIBUTE_PREFIX = 'attr:';
const DATE_FIELDS = new Set(['activity', 'created', 'due']);
const NUMBER_FIELDS = new Set(['priority', 'severity', 'effort']);

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

function parseMs(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.trim();
  const parsed = Date.parse(text.length === 10 ? `${text}T00:00:00Z` : text);
  return Number.isNaN(parsed) ? null : parsed;
}

function valueOf(subject: FieldFilterSubject, field: string): unknown {
  switch (field) {
    case 'activity': return subject.lastActivityMs ?? null;
    case 'created': return subject.createdMs ?? null;
    case 'due': return parseMs(subject.dueAt);
    case 'priority': return subject.priorityNum ?? null;
    case 'severity': return subject.severityNum ?? null;
    case 'effort': return subject.effortNum ?? null;
    case 'name': return subject.displayName;
    default:
      return field.startsWith(ATTRIBUTE_PREFIX) ? subject.attributes?.[field.slice(ATTRIBUTE_PREFIX.length)] ?? null : null;
  }
}

function compareDate(actual: unknown, op: string, expected: unknown): boolean {
  const actualMs = parseMs(actual);
  if (actualMs === null) return false;
  const text = String(expected ?? '').trim();
  // A calendar day compares by day, so "on or before 2026-10-25" includes everything that day.
  const wholeDay = text.length === 10;
  const left = wholeDay ? new Date(actualMs).toISOString().slice(0, 10) : actualMs;
  const right = wholeDay ? text : parseMs(text);
  if (right === null) return false;
  switch (op) {
    case 'gt': return left > right;
    case 'gte': return left >= right;
    case 'lt': return left < right;
    case 'lte': return left <= right;
    case 'neq': return left !== right;
    default: return left === right;
  }
}

function compareNumber(actual: number, op: string, expected: number): boolean {
  switch (op) {
    case 'gt': return actual > expected;
    case 'gte': return actual >= expected;
    case 'lt': return actual < expected;
    case 'lte': return actual <= expected;
    case 'neq': return actual !== expected;
    default: return actual === expected;
  }
}

/** Whether an item meets one field condition, with the same meaning as the server's `field_filters`: a missing value fails unless `include_missing` is set, and `older_than_days` and `within_days` count back from `now`. */
export function fieldMatches(subject: FieldFilterSubject, filter: GraphViewFieldFilter, now: number = Date.now()): boolean {
  const actual = valueOf(subject, filter.field);
  const missing = isBlank(actual);
  if (filter.op === 'missing') return missing;
  if (filter.op === 'exists') return !missing;
  if (missing) return Boolean(filter.include_missing);

  if (filter.op === 'older_than_days' || filter.op === 'within_days') {
    const actualMs = parseMs(actual);
    const days = Number(filter.value);
    if (actualMs === null || !Number.isFinite(days)) return false;
    const cutoff = now - days * DAY_MS;
    return filter.op === 'older_than_days' ? actualMs < cutoff : actualMs >= cutoff;
  }

  const expectedList = Array.isArray(filter.value) ? filter.value : [filter.value];
  const asDate = DATE_FIELDS.has(filter.field) || (!NUMBER_FIELDS.has(filter.field) && filter.field !== 'name' && typeof actual === 'string' && parseMs(actual) !== null && /^\d{4}-\d{2}-\d{2}/.test(actual));
  if (asDate) {
    if (filter.op === 'in') return expectedList.some((item) => compareDate(actual, 'eq', item));
    return compareDate(actual, filter.op, expectedList[0]);
  }

  const asNumber = NUMBER_FIELDS.has(filter.field) || typeof actual === 'number';
  if (asNumber && filter.op !== 'contains') {
    const actualNumber = Number(actual);
    if (!Number.isFinite(actualNumber)) return false;
    if (filter.op === 'in') return expectedList.some((item) => Number(item) === actualNumber);
    return compareNumber(actualNumber, filter.op, Number(expectedList[0]));
  }

  const text = String(actual).toLowerCase();
  if (filter.op === 'contains') return text.includes(String(expectedList[0] ?? '').toLowerCase());
  if (filter.op === 'in') return expectedList.some((item) => String(item).toLowerCase() === text);
  if (filter.op === 'neq') return text !== String(expectedList[0] ?? '').toLowerCase();
  return text === String(expectedList[0] ?? '').toLowerCase();
}

/** A short plain-language description of one condition, for the chip that shows what the assistant applied. */
export function describeFieldFilter(filter: GraphViewFieldFilter, labelForAttribute: (key: string) => string = (key) => key): string {
  const field = filter.field.startsWith(ATTRIBUTE_PREFIX)
    ? labelForAttribute(filter.field.slice(ATTRIBUTE_PREFIX.length))
    : FIELD_FILTER_LABELS[filter.field] ?? filter.field;
  const value = Array.isArray(filter.value) ? filter.value.map(String).join(', ') : String(filter.value ?? '');
  const days = Number(filter.value);
  const dayText = `${days} ${days === 1 ? 'day' : 'days'}`;
  const orMissing = filter.include_missing ? ' or not set' : '';
  const dated = DATE_FIELDS.has(filter.field) || /^\d{4}-\d{2}-\d{2}/.test(value);
  switch (filter.op) {
    case 'older_than_days': return `${field}: nothing newer than ${dayText} ago`;
    case 'within_days': return `${field}: in the last ${dayText}`;
    case 'missing': return `${field}: not set`;
    case 'exists': return `${field}: is set`;
    case 'gt': return dated ? `${field} after ${value}${orMissing}` : `${field} above ${value}${orMissing}`;
    case 'gte': return dated ? `${field} ${value} or later${orMissing}` : `${field} ${value} or above${orMissing}`;
    case 'lt': return dated ? `${field} before ${value}${orMissing}` : `${field} below ${value}${orMissing}`;
    case 'lte': return dated ? `${field} ${value} or earlier${orMissing}` : `${field} ${value} or below${orMissing}`;
    case 'neq': return `${field} is not ${value}${orMissing}`;
    case 'contains': return `${field} contains "${value}"${orMissing}`;
    case 'in': return `${field} is ${value}${orMissing}`;
    default: return `${field} is ${value}${orMissing}`;
  }
}
