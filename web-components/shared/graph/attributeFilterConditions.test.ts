import { describe, expect, it } from 'vitest'

import {
  conditionKindFor,
  conditionOpsFor,
  conditionRequests,
  describeCondition,
  isoDay,
  normalizeCondition,
  type FilterCondition,
} from './attributeFilterConditions'

const number = (op: FilterCondition['op'], value: string, value2?: string): FilterCondition => ({ kind: 'number', op, value, ...(value2 === undefined ? {} : { value2 }) })
const date = (op: FilterCondition['op'], value: string, value2?: string): FilterCondition => ({ kind: 'date', op, value, ...(value2 === undefined ? {} : { value2 }) })
const text = (op: FilterCondition['op'], value: string): FilterCondition => ({ kind: 'text', op, value })

describe('which fields are filtered by a rule', () => {
  it('uses a rule for numbers, dates, and text, and leaves the rest to picking values', () => {
    expect(conditionKindFor('number')).toBe('number')
    expect(conditionKindFor('date')).toBe('date')
    expect(conditionKindFor('text')).toBe('text')
    for (const other of ['enum', 'boolean', 'entity_ref', 'json', 'whatever']) expect(conditionKindFor(other)).toBeNull()
  })

  it('offers each kind its own comparisons', () => {
    expect(conditionOpsFor('number').map((choice) => choice.op)).toEqual(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between'])
    expect(conditionOpsFor('date').map((choice) => choice.op)).toEqual(['eq', 'lt', 'gt', 'between', 'within_days', 'older_than_days'])
    expect(conditionOpsFor('text').map((choice) => choice.op)).toEqual(['contains', 'eq', 'neq'])
  })
})

describe('normalizeCondition', () => {
  it('accepts a finished rule and trims it', () => {
    expect(normalizeCondition(number('gte', ' 3 '))).toEqual(number('gte', '3'))
    expect(normalizeCondition(date('lt', '2026-12-31'))).toEqual(date('lt', '2026-12-31'))
    expect(normalizeCondition(text('contains', ' acme '))).toEqual(text('contains', 'acme'))
    expect(normalizeCondition(date('within_days', '30'))).toEqual(date('within_days', '30'))
  })

  it('rejects what is unfinished or wrong, so nothing narrows on half a rule', () => {
    expect(normalizeCondition(number('gt', ''))).toBeNull()
    expect(normalizeCondition(number('gt', 'abc'))).toBeNull()
    expect(normalizeCondition(number('between', '3'))).toBeNull()
    expect(normalizeCondition(date('eq', '2026-1-5'))).toBeNull()
    expect(normalizeCondition(date('eq', '2026-02-30'))).toBeNull()
    expect(normalizeCondition(date('within_days', '0'))).toBeNull()
    expect(normalizeCondition(date('within_days', '2.5'))).toBeNull()
    expect(normalizeCondition(date('within_days', '99999'))).toBeNull()
    expect(normalizeCondition(text('contains', '   '))).toBeNull()
    // An operator the kind does not offer.
    expect(normalizeCondition(number('contains', '3'))).toBeNull()
  })

  it('puts a range typed backwards the right way round', () => {
    expect(normalizeCondition(number('between', '10', '2'))).toEqual(number('between', '2', '10'))
    expect(normalizeCondition(number('between', '9', '10'))).toEqual(number('between', '9', '10'))
    expect(normalizeCondition(date('between', '2026-12-31', '2026-01-01'))).toEqual(date('between', '2026-01-01', '2026-12-31'))
  })
})

describe('describeCondition', () => {
  it('reads as words', () => {
    expect(describeCondition(number('gte', '3'))).toBe('is at least 3')
    expect(describeCondition(number('between', '2', '10'))).toBe('is between 2 and 10')
    expect(describeCondition(date('lt', '2026-12-31'))).toBe('is before 2026-12-31')
    expect(describeCondition(date('older_than_days', '60'))).toBe('is older than 60 days')
    expect(describeCondition(date('within_days', '1'))).toBe('is within the last 1 day')
    expect(describeCondition(text('contains', 'acme'))).toBe('contains "acme"')
  })
})

describe('conditionRequests', () => {
  const now = new Date(2026, 11, 25, 17, 30)

  it('passes a single comparison through unchanged', () => {
    expect(conditionRequests(number('gt', '3'), now)).toEqual([{ op: 'gt', value: '3' }])
    expect(conditionRequests(text('contains', 'acme'), now)).toEqual([{ op: 'contains', value: 'acme' }])
  })

  it('turns a range into two comparisons that both must hold', () => {
    expect(conditionRequests(number('between', '2', '10'), now)).toEqual([
      { op: 'gte', value: '2' },
      { op: 'lte', value: '10' },
    ])
  })

  it('counts relative dates back from today to a calendar day', () => {
    expect(conditionRequests(date('older_than_days', '60'), now)).toEqual([{ op: 'lt', value: '2026-10-26' }])
    expect(conditionRequests(date('within_days', '7'), now)).toEqual([{ op: 'gte', value: '2026-12-18' }])
    // Across a year boundary.
    expect(conditionRequests(date('within_days', '30'), new Date(2026, 0, 10))).toEqual([{ op: 'gte', value: '2025-12-11' }])
  })

  it('writes a day with two-digit month and day', () => {
    expect(isoDay(new Date(2026, 0, 5))).toBe('2026-01-05')
  })
})
