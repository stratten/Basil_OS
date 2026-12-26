// @vitest-environment jsdom

import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import AttributeFilterSection from './AttributeFilterSection'
import type { AttributeFilterSelection } from './attributeFilters'
import * as graphApi from './entityGraphApi'

vi.mock('./entityGraphApi', () => ({ fetchAttributeValues: vi.fn() }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root
let latest: AttributeFilterSelection[] = []

const DEFINITIONS = [
  { id: '1', key: 'region', label: 'Region', value_type: 'text', ui_filterable: true },
  { id: '2', key: 'project', label: 'Project', value_type: 'entity_ref', ui_filterable: true },
  { id: '3', key: 'hidden', label: 'Hidden', value_type: 'text', ui_filterable: false },
  { id: '4', key: 'decisions', label: 'Decisions', value_type: 'number', ui_filterable: true },
  { id: '5', key: 'due', label: 'Due', value_type: 'date', ui_filterable: true },
  { id: '6', key: 'urgent', label: 'Urgent', value_type: 'boolean', ui_filterable: true },
  { id: '7', key: 'client', label: 'Client', value_type: 'entity_ref', ui_filterable: true },
]

const CLIENTS = Array.from({ length: 40 }, (_, index) => ({
  value: `c${index}`,
  label: `Client ${String(index).padStart(2, '0')}`,
  count: 1,
  // The higher the number, the more recently it was active.
  recent_at: `2026-01-${String(index % 28 + 1).padStart(2, '0')}T00:00:00Z`,
}))

function Harness({ initial = [] as AttributeFilterSelection[], types = ['agent_task'] }) {
  const [selections, setSelections] = useState<AttributeFilterSelection[]>(initial)
  latest = selections
  return <AttributeFilterSection definitions={DEFINITIONS} entityTypes={types} selections={selections} onChange={setSelections} />
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function summary(label: string): HTMLButtonElement {
  const match = Array.from(container.querySelectorAll<HTMLButtonElement>('.basil-disclosure-section__summary')).find((node) => node.textContent?.startsWith(label))
  if (!match) throw new Error(`No field ${label}`)
  return match
}

/** A chip in one field's group, because every field has its own "No value". */
function chip(label: string, field?: string): HTMLButtonElement {
  const scope: ParentNode = field ? (summary(field).closest('.attribute-filter-section__field') as ParentNode) : container
  const match = Array.from(scope.querySelectorAll<HTMLButtonElement>('.attribute-filter-chip')).find((node) => node.textContent === label)
  if (!match) throw new Error(`No chip ${label}`)
  return match
}

function setInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function fieldInputs(field: string): HTMLInputElement[] {
  return Array.from((summary(field).closest('.attribute-filter-section__field') as ParentNode).querySelectorAll<HTMLInputElement>('.attribute-filter-input'))
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  latest = []
  vi.mocked(graphApi.fetchAttributeValues).mockImplementation(async (key: string) => ({
    key,
    value_type: key === 'project' ? 'entity_ref' : 'text',
    values: key === 'client' ? CLIENTS : key === 'project' ? [{ value: 'p1', label: 'Apollo', count: 2 }] : [{ value: 'emea', label: 'emea', count: 4 }, { value: 'apac', label: 'apac', count: 1 }],
  }))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe('AttributeFilterSection', () => {
  it('lists the filterable fields only and loads no values until one is opened', async () => {
    await act(async () => root.render(<Harness />))
    expect(container.textContent).toContain('Region')
    expect(container.textContent).toContain('Project')
    expect(container.textContent).not.toContain('Hidden')
    expect(graphApi.fetchAttributeValues).not.toHaveBeenCalled()
    await act(async () => summary('Region').click())
    await flush()
    expect(graphApi.fetchAttributeValues).toHaveBeenCalledTimes(1)
    expect(graphApi.fetchAttributeValues).toHaveBeenCalledWith('region', ['agent_task'])
  })

  it('picks values, including No value, by their names and counts', async () => {
    await act(async () => root.render(<Harness />))
    await act(async () => summary('Project').click())
    await flush()
    await act(async () => chip('Apollo (2)').click())
    await act(async () => chip('No value', 'Project').click())
    expect(latest).toEqual([{ key: 'project', label: 'Project', values: [{ value: 'p1', label: 'Apollo' }], includeMissing: true }])
    expect(chip('Apollo (2)').getAttribute('aria-pressed')).toBe('true')
    expect(container.textContent).toContain('2 selected')
  })

  it('starts a field open and loads its values when it already has a choice', async () => {
    await act(async () => root.render(<Harness initial={[{ key: 'region', label: 'Region', values: [{ value: 'emea', label: 'emea' }], includeMissing: false }]} />))
    await flush()
    expect(graphApi.fetchAttributeValues).toHaveBeenCalledWith('region', ['agent_task'])
    expect(chip('emea (4)').getAttribute('aria-pressed')).toBe('true')
  })

  it('reloads values when the entity types change', async () => {
    await act(async () => root.render(<Harness initial={[{ key: 'region', label: 'Region', values: [{ value: 'emea', label: 'emea' }], includeMissing: false }]} types={['agent_task']} />))
    await flush()
    await act(async () => root.render(<Harness initial={[{ key: 'region', label: 'Region', values: [{ value: 'emea', label: 'emea' }], includeMissing: false }]} types={['meeting']} />))
    await flush()
    expect(graphApi.fetchAttributeValues).toHaveBeenLastCalledWith('region', ['meeting'])
  })

  it('says so when values fail to load, and retries', async () => {
    vi.mocked(graphApi.fetchAttributeValues).mockRejectedValueOnce(new Error('down'))
    await act(async () => root.render(<Harness />))
    await act(async () => summary('Project').click())
    await flush()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not load the values for Project.')
    await act(async () => container.querySelector<HTMLButtonElement>('.attribute-filter-section__retry')!.click())
    await flush()
    expect(chip('Apollo (2)')).toBeTruthy()
  })

  it('filters a number by a comparison and never lists its stored values', async () => {
    await act(async () => root.render(<Harness />))
    await act(async () => summary('Decisions').click())
    await flush()
    expect(graphApi.fetchAttributeValues).not.toHaveBeenCalled()
    const [amount] = fieldInputs('Decisions')
    await act(async () => setInput(amount, '3'))
    await act(async () => { amount.focus(); amount.blur() })
    expect(latest).toEqual([{ key: 'decisions', label: 'Decisions', values: [], includeMissing: false, condition: { kind: 'number', op: 'eq', value: '3' } }])
    expect(container.textContent).toContain('1 selected')
    await act(async () => chip('No value', 'Decisions').click())
    expect(latest[0].includeMissing).toBe(true)
    expect(latest[0].condition?.value).toBe('3')
  })

  it('filters a date by a comparison rather than by the dates on records', async () => {
    await act(async () => root.render(<Harness />))
    await act(async () => summary('Due').click())
    await flush()
    expect(graphApi.fetchAttributeValues).not.toHaveBeenCalled()
    const [day] = fieldInputs('Due')
    expect(day.type).toBe('date')
    await act(async () => setInput(day, '2026-03-01'))
    await act(async () => day.dispatchEvent(new Event('change', { bubbles: true })))
    expect(latest[0].condition).toEqual({ kind: 'date', op: 'eq', value: '2026-03-01' })
  })

  it('offers a yes or no field as exactly two choices, without counts', async () => {
    await act(async () => root.render(<Harness />))
    await act(async () => summary('Urgent').click())
    await flush()
    expect(graphApi.fetchAttributeValues).not.toHaveBeenCalled()
    await act(async () => chip('Yes', 'Urgent').click())
    expect(latest).toEqual([{ key: 'urgent', label: 'Urgent', values: [{ value: 'true', label: 'Yes' }], includeMissing: false }])
    expect(chip('No', 'Urgent')).toBeTruthy()
  })

  it('shows the few most recent of many records as chips and finds the rest by searching', async () => {
    await act(async () => root.render(<Harness />))
    await act(async () => summary('Client').click())
    await flush()
    const group = summary('Client').closest('.attribute-filter-section__field') as HTMLElement
    const shortcuts = Array.from(group.querySelectorAll('.attribute-filter-chip')).map((node) => node.textContent)
    // Five most recent, then "No value": it is a handful, not all forty.
    expect(shortcuts).toHaveLength(6)
    expect(shortcuts[0]).toBe('Client 27 (1)')
    const box = group.querySelector<HTMLInputElement>('input[role="combobox"]')!
    await act(async () => setInput(box, 'client 03'))
    const options = Array.from(group.querySelectorAll('[role="option"]'))
    expect(options).toHaveLength(1)
    await act(async () => (options[0] as HTMLElement).click())
    expect(latest[0].values).toEqual([{ value: 'c3', label: 'Client 03' }])
    // A pick found by searching stays on the list as a chip, so it can be switched off.
    expect(chip('Client 03 (1)', 'Client').getAttribute('aria-pressed')).toBe('true')
    expect(group.querySelector('[role="listbox"]')).toBeNull()
  })

  it('says nothing matches when a search finds nothing', async () => {
    await act(async () => root.render(<Harness />))
    await act(async () => summary('Client').click())
    await flush()
    const group = summary('Client').closest('.attribute-filter-section__field') as HTMLElement
    await act(async () => setInput(group.querySelector<HTMLInputElement>('input[role="combobox"]')!, 'zzz'))
    expect(group.querySelector('[role="listbox"]')?.textContent).toContain('Nothing matches.')
  })

  it('renders nothing when no field can be filtered', async () => {
    await act(async () => root.render(<AttributeFilterSection definitions={[]} selections={[]} onChange={vi.fn()} />))
    expect(container.innerHTML).toBe('')
  })
})
