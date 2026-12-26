// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import EntityAttributeEditor from './EntityAttributeEditor'
import * as graphApi from './entityGraphApi'
import * as detailsApi from './entityDetailsApi'
import type { AttributeDefinition, GraphAttribute } from './types'

vi.mock('./entityGraphApi', () => ({
  listAttributeDefinitions: vi.fn(),
  setGraphEntityAttribute: vi.fn(),
  deleteGraphEntityAttribute: vi.fn(),
  searchGraphEntities: vi.fn(),
}))
vi.mock('./entityDetailsApi', () => ({ fetchEntityDetails: vi.fn() }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root

function definition(overrides: Partial<AttributeDefinition>): AttributeDefinition {
  return { id: `def-${overrides.key}`, entity_type: null, key: 'note', label: 'Note', value_type: 'text', description: '', is_builtin: false, ui_editable: true, ui_filterable: true, ...overrides }
}

function attribute(key: string, value: unknown, valueType = 'text'): GraphAttribute {
  return { id: `a-${key}`, entity_id: 'e1', attr_key: key, value_type: valueType, value, state: 'active', origin: 'user', last_actor: 'user', reason: '' }
}

function details(overrides: Partial<detailsApi.EntityDetails> = {}): detailsApi.EntityDetails {
  return { entity_id: 'e1', entity_type: 'agent_task', display_name: 'T', fields: [], attributes: [], owner_task: null, reference_links: [], ...overrides }
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function renderEditor(definitions: AttributeDefinition[], attributes: GraphAttribute[] = [], props: Partial<React.ComponentProps<typeof EntityAttributeEditor>> = {}, entityDetails = details()) {
  vi.mocked(graphApi.listAttributeDefinitions).mockResolvedValue(definitions)
  vi.mocked(detailsApi.fetchEntityDetails).mockResolvedValue(entityDetails)
  const onUpdated = vi.fn()
  await act(async () => {
    root.render(<EntityAttributeEditor entityId="e1" attributes={attributes} onUpdated={onUpdated} {...props} />)
  })
  await flush()
  return { onUpdated }
}

function field(key: string): HTMLElement {
  const node = container.querySelector<HTMLElement>(`[data-attribute-key="${key}"]`)
  if (!node) throw new Error(`No field row for ${key}`)
  return node
}

async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  })
  await flush()
}

async function choose(row: HTMLElement, optionValue: string) {
  await act(async () => {
    row.querySelector<HTMLButtonElement>('.tokenized-select__trigger')!.click()
  })
  await act(async () => {
    document.body.querySelector<HTMLButtonElement>(`[role="option"][data-value="${optionValue}"]`)!.click()
  })
  await flush()
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.mocked(graphApi.setGraphEntityAttribute).mockResolvedValue({})
  vi.mocked(graphApi.deleteGraphEntityAttribute).mockResolvedValue({ values_removed: 1, links_removed: 0 })
  vi.mocked(graphApi.searchGraphEntities).mockResolvedValue([])
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe('EntityAttributeEditor', () => {
  it('draws one row per editable field and leaves out hidden and JSON fields', async () => {
    await renderEditor([
      definition({ key: 'note', label: 'Note' }),
      definition({ key: 'secret', label: 'Secret', ui_editable: false }),
      definition({ key: 'blob', label: 'Blob', value_type: 'json' }),
    ], [], { entityType: 'agent_task' })
    expect(container.querySelector('[data-attribute-key="note"]')).not.toBeNull()
    expect(container.querySelector('[data-attribute-key="secret"]')).toBeNull()
    expect(container.querySelector('[data-attribute-key="blob"]')).toBeNull()
    expect(graphApi.listAttributeDefinitions).toHaveBeenCalledWith('agent_task')
  })

  it('reads the entity type from the details when the caller gives none', async () => {
    await renderEditor([definition({ key: 'note' })], [], {}, details({ entity_type: 'meeting' }))
    expect(graphApi.listAttributeDefinitions).toHaveBeenCalledWith('meeting')
  })

  it('saves a text value on blur and clears it when emptied', async () => {
    const { onUpdated } = await renderEditor([definition({ key: 'note', label: 'Note' })], [attribute('note', 'old')], { entityType: 'agent_task' })
    const input = field('note').querySelector('input')!
    expect(input.value).toBe('old')
    await typeInto(input, 'new text')
    expect(graphApi.setGraphEntityAttribute).toHaveBeenCalledWith('e1', { attr_key: 'note', value: 'new text', value_type: 'text' })
    expect(onUpdated).toHaveBeenCalledTimes(1)
    await typeInto(input, '')
    expect(graphApi.deleteGraphEntityAttribute).toHaveBeenCalledWith('e1', 'note')
  })

  it('does not save when the value did not change', async () => {
    await renderEditor([definition({ key: 'note' })], [attribute('note', 'same')], { entityType: 'agent_task' })
    await typeInto(field('note').querySelector('input')!, 'same')
    expect(graphApi.setGraphEntityAttribute).not.toHaveBeenCalled()
  })

  it('refuses an effort outside 1 to 10 and says why', async () => {
    await renderEditor([definition({ key: 'effort', label: 'Effort', value_type: 'number' })], [], { entityType: 'agent_task' })
    await typeInto(field('effort').querySelector('input')!, '11')
    expect(graphApi.setGraphEntityAttribute).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Effort must be between 1 and 10.')
  })

  it('shows the Clear button only for a field that is set, and it deletes the value', async () => {
    await renderEditor([
      definition({ key: 'note', label: 'Note' }),
      definition({ key: 'other', label: 'Other' }),
    ], [attribute('note', 'x')], { entityType: 'agent_task' })
    expect(field('other').querySelector('.shared-graph-field__clear')).toBeNull()
    await act(async () => field('note').querySelector<HTMLButtonElement>('.shared-graph-field__clear')!.click())
    await flush()
    expect(graphApi.deleteGraphEntityAttribute).toHaveBeenCalledWith('e1', 'note')
  })

  it('stores a boolean from its switch and an enum from its list', async () => {
    await renderEditor([
      definition({ key: 'billable', label: 'Billable', value_type: 'boolean' }),
      definition({ key: 'stage', label: 'Stage', value_type: 'enum', enum_values: ['draft', 'final'] }),
    ], [], { entityType: 'agent_task' })
    await act(async () => field('billable').querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    await flush()
    expect(graphApi.setGraphEntityAttribute).toHaveBeenCalledWith('e1', { attr_key: 'billable', value: true, value_type: 'boolean' })
    await choose(field('stage'), 'final')
    expect(graphApi.setGraphEntityAttribute).toHaveBeenCalledWith('e1', { attr_key: 'stage', value: 'final', value_type: 'enum' })
  })

  it('offers only existing records of the target type for an entity_ref field', async () => {
    vi.mocked(graphApi.searchGraphEntities).mockResolvedValue([
      { id: 'p1', entity_type: 'project', display_name: 'Apollo' } as never,
    ])
    await renderEditor([definition({ key: 'project', label: 'Project', value_type: 'entity_ref', target_entity_type: 'project' })], [], { entityType: 'agent_task' })
    expect(graphApi.searchGraphEntities).toHaveBeenCalledWith('', ['project'], 100)
    await choose(field('project'), 'p1')
    expect(graphApi.setGraphEntityAttribute).toHaveBeenCalledWith('e1', { attr_key: 'project', value: 'p1', value_type: 'entity_ref' })
    expect(graphApi.deleteGraphEntityAttribute).not.toHaveBeenCalled()
  })

  it('retires the old link before pointing an entity_ref field at another record', async () => {
    vi.mocked(graphApi.searchGraphEntities).mockResolvedValue([
      { id: 'p1', entity_type: 'project', display_name: 'Apollo' } as never,
      { id: 'p2', entity_type: 'project', display_name: 'Gemini' } as never,
    ])
    await renderEditor(
      [definition({ key: 'project', label: 'Project', value_type: 'entity_ref', target_entity_type: 'project' })],
      [],
      { entityType: 'agent_task' },
      details({ reference_links: [{ key: 'project', entity_id: 'p1', display_name: 'Apollo', entity_type: 'project' }] }),
    )
    expect(field('project').querySelector('.tokenized-select__trigger')?.textContent).toContain('Apollo')
    await choose(field('project'), 'p2')
    const order = [
      vi.mocked(graphApi.deleteGraphEntityAttribute).mock.invocationCallOrder[0],
      vi.mocked(graphApi.setGraphEntityAttribute).mock.invocationCallOrder[0],
    ]
    expect(order[0]).toBeLessThan(order[1])
    expect(graphApi.setGraphEntityAttribute).toHaveBeenCalledWith('e1', { attr_key: 'project', value: 'p2', value_type: 'entity_ref' })
  })

  it('disables an entity_ref field that has no records to choose from', async () => {
    await renderEditor([definition({ key: 'project', label: 'Project', value_type: 'entity_ref', target_entity_type: 'project' })], [], { entityType: 'agent_task' })
    const trigger = field('project').querySelector<HTMLButtonElement>('.tokenized-select__trigger')!
    expect(trigger.disabled).toBe(true)
    expect(trigger.textContent).toContain('No project records yet')
  })

  it('shows the error from a failed save and keeps the editor usable', async () => {
    vi.mocked(graphApi.setGraphEntityAttribute).mockRejectedValue(new Error('Backend said no'))
    await renderEditor([definition({ key: 'note' })], [], { entityType: 'agent_task' })
    await typeInto(field('note').querySelector('input')!, 'x')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Backend said no')
    expect(field('note').querySelector('input')!.disabled).toBe(false)
  })

  it('says so when no field is set up to edit', async () => {
    await renderEditor([], [], { entityType: 'agent_task' })
    expect(container.textContent).toContain('No fields are set up to edit here')
  })
})
