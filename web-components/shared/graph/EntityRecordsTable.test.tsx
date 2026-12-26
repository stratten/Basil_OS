// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import EntityRecordsTable, { ENTITY_RECORDS_PAGE_SIZE } from './EntityRecordsTable'
import * as graphApi from './entityGraphApi'
import type { AttributeDefinition, EntityRecord } from './types'

vi.mock('./entityGraphApi', () => ({ queryEntityRecords: vi.fn() }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.clearAllMocks()
})

function definition(key: string, label: string, valueType: string): AttributeDefinition {
  return { id: key, entity_type: 'client', key, label, value_type: valueType, description: '', is_builtin: false } as AttributeDefinition
}

function record(id: string, name: string, overrides: Partial<EntityRecord> = {}): EntityRecord {
  return { id, entity_type: 'client', display_name: name, summary: '', work_state: 'in_progress', waiting_on_user: false, attributes: {}, ...overrides }
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function mount(definitions: AttributeDefinition[]) {
  await act(async () => {
    root.render(<EntityRecordsTable entityType="client" typeLabel="client" attributeDefinitions={definitions} />)
  })
  await flush()
}

function text() {
  return container.textContent ?? ''
}

function button(name: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === name)
  if (!found) throw new Error(`No button named ${name}`)
  return found
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click()
  })
  await flush()
}

describe('EntityRecordsTable', () => {
  it('loads the list again when the host changes the reload signal, so a restored item appears without leaving the tab', async () => {
    vi.mocked(graphApi.queryEntityRecords)
      .mockResolvedValueOnce({ records: [], total: 0, offset: 0, hasMore: false })
      .mockResolvedValueOnce({ records: [record('c1', 'Restored client')], total: 1, offset: 0, hasMore: false })
    await act(async () => {
      root.render(<EntityRecordsTable entityType="client" typeLabel="client" attributeDefinitions={[]} reloadSignal={0} />)
    })
    await flush()
    expect(text()).toContain('No client records yet')
    await act(async () => {
      root.render(<EntityRecordsTable entityType="client" typeLabel="client" attributeDefinitions={[]} reloadSignal={1} />)
    })
    await flush()
    expect(graphApi.queryEntityRecords).toHaveBeenCalledTimes(2)
    expect(text()).toContain('Restored client')
    expect(text()).not.toContain('No client records yet')
  })

  it('lists records with their field values and flags the ones waiting on the user', async () => {
    vi.mocked(graphApi.queryEntityRecords).mockResolvedValue({
      records: [
        record('c1', 'Acme Corp', { attributes: { arr: 250000, tags: ['gold', 'emea'], active: true }, waiting_on_user: true }),
        record('c2', 'Globex', { work_state: null }),
      ],
      total: 2,
      offset: 0,
      hasMore: false,
    })
    await mount([definition('arr', 'ARR', 'number'), definition('tags', 'Tags', 'string_list'), definition('active', 'Active', 'boolean')])
    const headers = Array.from(container.querySelectorAll('th')).map((th) => th.textContent)
    expect(headers).toEqual(expect.arrayContaining(['ARR', 'Tags', 'Active']))
    expect(text()).toContain('Acme Corp')
    expect(text()).toContain('250000')
    expect(text()).toContain('gold, emea')
    expect(text()).toContain('Yes')
    expect(text()).toContain('Waiting on you')
    expect(text()).toContain('Untracked')
    expect(text()).toContain('1–2 of 2')
    expect(graphApi.queryEntityRecords).toHaveBeenCalledWith('client', { search: '', limit: ENTITY_RECORDS_PAGE_SIZE, offset: 0 })
  })

  it('shows an empty state, and a different one when a search finds nothing', async () => {
    vi.mocked(graphApi.queryEntityRecords).mockResolvedValue({ records: [], total: 0, offset: 0, hasMore: false })
    await mount([])
    expect(text()).toContain('No client records yet.')

    vi.useFakeTimers()
    const input = container.querySelector('input[aria-label="Search client records"]') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, 'zzz')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    vi.useRealTimers()
    await flush()
    expect(text()).toContain('No client records match "zzz".')
    expect(graphApi.queryEntityRecords).toHaveBeenLastCalledWith('client', { search: 'zzz', limit: ENTITY_RECORDS_PAGE_SIZE, offset: 0 })
  })

  it('pages through long lists and returns to the first page', async () => {
    const total = ENTITY_RECORDS_PAGE_SIZE + 5
    vi.mocked(graphApi.queryEntityRecords).mockImplementation(async (_type, options) => {
      const offset = options?.offset ?? 0
      const count = Math.min(ENTITY_RECORDS_PAGE_SIZE, total - offset)
      return {
        records: Array.from({ length: count }, (_, i) => record(`r${offset + i}`, `Client ${offset + i + 1}`)),
        total,
        offset,
        hasMore: offset + count < total,
      }
    })
    await mount([])
    expect(text()).toContain('Client 1')
    expect(button('Previous').disabled).toBe(true)
    await click(button('Next'))
    expect(text()).toContain(`Client ${ENTITY_RECORDS_PAGE_SIZE + 1}`)
    expect(text()).toContain(`${ENTITY_RECORDS_PAGE_SIZE + 1}–${total} of ${total}`)
    expect(button('Next').disabled).toBe(true)
    await click(button('Previous'))
    expect(text()).toContain('Client 1')
  })

  it('reports a load failure and retries', async () => {
    vi.mocked(graphApi.queryEntityRecords)
      .mockRejectedValueOnce(new Error('The database is busy.'))
      .mockResolvedValueOnce({ records: [record('c1', 'Acme Corp')], total: 1, offset: 0, hasMore: false })
    await mount([])
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    expect(text()).toContain('The database is busy.')
    await click(button('Try again'))
    expect(text()).toContain('Acme Corp')
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('notes fields beyond the column limit instead of silently dropping them', async () => {
    const many = Array.from({ length: 8 }, (_, i) => definition(`k${i}`, `Field ${i}`, 'string'))
    vi.mocked(graphApi.queryEntityRecords).mockResolvedValue({ records: [record('c1', 'Acme Corp')], total: 1, offset: 0, hasMore: false })
    await mount(many)
    expect(text()).toContain('2 more fields are not shown as columns.')
    expect(Array.from(container.querySelectorAll('th')).map((th) => th.textContent)).not.toContain('Field 7')
  })
})
