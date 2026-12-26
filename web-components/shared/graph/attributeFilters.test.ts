import { describe, expect, it } from 'vitest'

import {
  countActiveSelections,
  describeSelection,
  filterableDefinitions,
  removeSelection,
  setSelectionCondition,
  sanitizeSelections,
  toAttributeFilterRequests,
  toggleSelectionMissing,
  toggleSelectionValue,
  type AttributeFilterSelection,
} from './attributeFilters'

const REGION = { key: 'region', label: 'Region' }

describe('attribute filter selections', () => {
  it('adds and removes a value, and drops the selection once nothing is picked', () => {
    const picked = toggleSelectionValue([], REGION, { value: 'emea', label: 'EMEA' })
    expect(picked).toEqual([{ key: 'region', label: 'Region', values: [{ value: 'emea', label: 'EMEA' }], includeMissing: false }])
    expect(toggleSelectionValue(picked, REGION, { value: 'emea', label: 'EMEA' })).toEqual([])
  })

  it('keeps picked values and "No value" together and drops the selection only when both are off', () => {
    let selections = toggleSelectionMissing([], REGION)
    selections = toggleSelectionValue(selections, REGION, { value: 'apac', label: 'APAC' })
    expect(selections[0]).toMatchObject({ includeMissing: true, values: [{ value: 'apac', label: 'APAC' }] })
    selections = toggleSelectionMissing(selections, REGION)
    expect(selections[0].includeMissing).toBe(false)
    selections = toggleSelectionValue(selections, REGION, { value: 'apac', label: 'APAC' })
    expect(selections).toEqual([])
  })

  it('turns selections into backend filters', () => {
    const selections: AttributeFilterSelection[] = [
      { key: 'region', label: 'Region', values: [{ value: 'emea', label: 'EMEA' }], includeMissing: true },
      { key: 'project', label: 'Project', values: [], includeMissing: true },
      { key: 'stage', label: 'Stage', values: [{ value: 'draft', label: 'Draft' }], includeMissing: false },
      { key: 'empty', label: 'Empty', values: [], includeMissing: false },
    ]
    expect(toAttributeFilterRequests(selections)).toEqual([
      { key: 'region', op: 'in', value: ['emea'], include_missing: true },
      { key: 'project', op: 'missing' },
      { key: 'stage', op: 'in', value: ['draft'] },
    ])
    expect(countActiveSelections(selections)).toBe(3)
  })

  it('describes a selection for its chip', () => {
    expect(describeSelection({ key: 'region', label: 'Region', values: [{ value: 'a', label: 'EMEA' }, { value: 'b', label: 'APAC' }], includeMissing: true })).toBe('Region: EMEA, APAC, No value')
    expect(describeSelection({ key: 'p', label: 'Project', values: [], includeMissing: true })).toBe('Project: No value')
  })

  it('removes one field and leaves the rest', () => {
    const selections = toggleSelectionValue(toggleSelectionValue([], REGION, { value: 'a', label: 'A' }), { key: 'stage', label: 'Stage' }, { value: 'b', label: 'B' })
    expect(removeSelection(selections, 'region').map((item) => item.key)).toEqual(['stage'])
  })

  it('offers only fields that are filterable, once per key, and never JSON', () => {
    const defs = [
      { key: 'a', value_type: 'text', ui_filterable: true },
      { key: 'a', value_type: 'text', ui_filterable: true },
      { key: 'b', value_type: 'text', ui_filterable: false },
      { key: 'c', value_type: 'json' },
      { key: 'd', value_type: 'enum' },
    ]
    expect(filterableDefinitions(defs).map((item) => item.key)).toEqual(['a', 'd'])
    expect(filterableDefinitions(undefined)).toEqual([])
  })

  it('sanitizes stored selections', () => {
    expect(
      sanitizeSelections([
        { key: 'region', label: 'Region', values: [{ value: 'a', label: 'A' }, { value: 3 }, null], includeMissing: 'yes' },
        { key: 'stage', values: [], includeMissing: true },
        { key: 'dead', values: [], includeMissing: false },
        { key: 'region', values: [{ value: 'dup', label: 'Dup' }] },
        { values: [{ value: 'a', label: 'A' }] },
        'junk',
      ]),
    ).toEqual([
      { key: 'region', label: 'Region', values: [{ value: 'a', label: 'A' }], includeMissing: false },
      { key: 'stage', label: 'stage', values: [], includeMissing: true },
    ])
    expect(sanitizeSelections('nope')).toEqual([])
  })
})


describe('rules on a field', () => {
  const DECISIONS = { key: 'decisions', label: 'Decisions' }
  const now = new Date(2026, 11, 25)

  it('sets a finished rule, replaces it, and clears it when it is unfinished or removed', () => {
    let selections = setSelectionCondition([], DECISIONS, { kind: 'number', op: 'gte', value: '3' })
    expect(selections).toEqual([{ key: 'decisions', label: 'Decisions', values: [], includeMissing: false, condition: { kind: 'number', op: 'gte', value: '3' } }])
    selections = setSelectionCondition(selections, DECISIONS, { kind: 'number', op: 'lt', value: '9' })
    expect(selections[0].condition).toEqual({ kind: 'number', op: 'lt', value: '9' })
    expect(setSelectionCondition(selections, DECISIONS, { kind: 'number', op: 'lt', value: '' })).toEqual([])
    expect(setSelectionCondition(selections, DECISIONS, null)).toEqual([])
  })

  it('keeps "No value" when the rule is cleared, and the rule when "No value" is toggled', () => {
    let selections = setSelectionCondition([], DECISIONS, { kind: 'number', op: 'gt', value: '1' })
    selections = toggleSelectionMissing(selections, DECISIONS)
    expect(selections[0]).toMatchObject({ includeMissing: true, condition: { op: 'gt' } })
    selections = setSelectionCondition(selections, DECISIONS, null)
    expect(selections[0]).toMatchObject({ includeMissing: true })
    expect(selections[0].condition).toBeUndefined()
  })

  it('turns a rule into backend filters, and carries "No value" on each of a range', () => {
    const selections: AttributeFilterSelection[] = [
      { key: 'decisions', label: 'Decisions', values: [], includeMissing: false, condition: { kind: 'number', op: 'gte', value: '3' } },
      { key: 'score', label: 'Score', values: [], includeMissing: true, condition: { kind: 'number', op: 'between', value: '2', value2: '8' } },
      { key: 'review', label: 'Review', values: [], includeMissing: false, condition: { kind: 'date', op: 'older_than_days', value: '60' } },
      { key: 'name', label: 'Name', values: [{ value: 'a', label: 'A' }], includeMissing: false, condition: { kind: 'text', op: 'contains', value: 'acme' } },
    ]
    expect(toAttributeFilterRequests(selections, now)).toEqual([
      { key: 'decisions', op: 'gte', value: '3' },
      { key: 'score', op: 'gte', value: '2', include_missing: true },
      { key: 'score', op: 'lte', value: '8', include_missing: true },
      { key: 'review', op: 'lt', value: '2026-10-26' },
      { key: 'name', op: 'in', value: ['a'] },
      { key: 'name', op: 'contains', value: 'acme' },
    ])
    expect(countActiveSelections(selections)).toBe(4)
  })

  it('describes a rule for its chip, with picks and "No value" after it', () => {
    expect(describeSelection({ key: 'decisions', label: 'Decisions', values: [], includeMissing: true, condition: { kind: 'number', op: 'gte', value: '3' } })).toBe('Decisions: is at least 3, No value')
  })

  it('keeps a stored rule only when it is still valid', () => {
    const stored = [
      { key: 'decisions', label: 'Decisions', values: [], includeMissing: false, condition: { kind: 'number', op: 'between', value: '10', value2: '2' } },
      { key: 'bad', label: 'Bad', values: [], includeMissing: false, condition: { kind: 'number', op: 'contains', value: '2' } },
      { key: 'worse', label: 'Worse', values: [], includeMissing: false, condition: { kind: 'date', op: 'eq', value: 'tomorrow' } },
    ]
    const clean = sanitizeSelections(stored)
    expect(clean.map((item) => item.key)).toEqual(['decisions'])
    expect(clean[0].condition).toEqual({ kind: 'number', op: 'between', value: '2', value2: '10' })
  })
})
