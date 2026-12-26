// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import RecordAttributesChip, { countSetFields } from './RecordAttributesChip'
import RecordTriggerChip from './RecordTriggerChip'
import * as graphApi from './entityGraphApi'
import * as detailsApi from './entityDetailsApi'
import type { AttributeDefinition, GraphAttribute, GraphEdge, RecordGraphContext } from './types'

vi.mock('./entityGraphApi', () => ({
  listAttributeDefinitions: vi.fn(),
  fetchRecordGraphContext: vi.fn(),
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

function attribute(key: string, value: unknown, state: GraphAttribute['state'] = 'active'): GraphAttribute {
  return { id: `a-${key}`, entity_id: 'e1', attr_key: key, value_type: 'text', value, state, origin: 'user', last_actor: 'user', reason: '' } as GraphAttribute
}

function edge(role: string, state: GraphEdge['state'] = 'active'): GraphEdge {
  return { id: `edge-${role}`, from_entity_id: 'e1', to_entity_id: 'p1', edge_type: 'belongs_to', role, state } as GraphEdge
}

function context(attributes: GraphAttribute[], edges: GraphEdge[] = []): RecordGraphContext {
  return {
    entity: { id: 'e1', entity_type: 'todo', display_name: 'Todo' },
    neighborhood: { attributes, edges },
    related_work: [],
    annotations: [],
  } as unknown as RecordGraphContext
}

const DEFINITIONS = [
  definition({ key: 'region', label: 'Region' }),
  definition({ key: 'owner', label: 'Owner' }),
  definition({ key: 'project', label: 'Project', value_type: 'entity_ref' }),
  definition({ key: 'raw', label: 'Raw', value_type: 'json' }),
  definition({ key: 'locked', label: 'Locked', ui_editable: false }),
]

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function renderChip(sourceRecordId: string | null = 'todo-1') {
  await act(async () => {
    root.render(<RecordAttributesChip entityType="todo" sourceRecordId={sourceRecordId} />)
  })
  await flush()
}

const chip = () => container.querySelector<HTMLButtonElement>('button.shared-graph-trigger-chip')

describe('countSetFields', () => {
  it('counts editable fields with a stored value or an active link and ignores the rest', () => {
    const attributes = [attribute('region', 'EMEA'), attribute('owner', ''), attribute('raw', '{}'), attribute('locked', 'x'), attribute('stale', 'x')]
    expect(countSetFields(DEFINITIONS, attributes, [edge('project')], 'e1')).toBe(2)
    expect(countSetFields(DEFINITIONS, attributes, [edge('project', 'undone')], 'e1')).toBe(1)
    expect(countSetFields(DEFINITIONS, attributes, [edge('other')], 'e1')).toBe(1)
    expect(countSetFields(DEFINITIONS, [attribute('region', 'EMEA', 'suggested')], [], 'e1')).toBe(0)
    expect(countSetFields([], attributes, [], 'e1')).toBe(0)
  })
})

describe('RecordTriggerChip', () => {
  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('shows the count and the review dot only when there is something to show, and reports clicks', async () => {
    const onClick = vi.fn()
    await act(async () => {
      root.render(<RecordTriggerChip icon={<i data-testid="glyph" />} count={0} label="Links" onClick={onClick} />)
    })
    expect(chip()!.className).not.toContain('--active')
    expect(container.querySelector('.shared-graph-trigger-chip__count')).toBeNull()
    expect(container.querySelector('.shared-graph-trigger-chip__dot')).toBeNull()

    await act(async () => {
      root.render(<RecordTriggerChip icon={<i data-testid="glyph" />} count={3} flagged label="Links (3)" onClick={onClick} />)
    })
    expect(chip()!.className).toContain('--active')
    expect(container.querySelector('.shared-graph-trigger-chip__count')!.textContent).toBe('3')
    expect(container.querySelector('.shared-graph-trigger-chip__dot')).not.toBeNull()
    expect(chip()!.getAttribute('aria-label')).toBe('Links (3)')
    await act(async () => { chip()!.click() })
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('RecordAttributesChip', () => {
  beforeEach(() => {
    vi.mocked(graphApi.listAttributeDefinitions).mockReset().mockResolvedValue(DEFINITIONS)
    vi.mocked(graphApi.fetchRecordGraphContext).mockReset().mockResolvedValue(context([attribute('region', 'EMEA')], [edge('project')]))
    vi.mocked(graphApi.setGraphEntityAttribute).mockReset().mockResolvedValue(undefined as never)
    vi.mocked(graphApi.searchGraphEntities).mockReset().mockResolvedValue([])
    vi.mocked(detailsApi.fetchEntityDetails).mockReset().mockResolvedValue({
      entity_id: 'e1', entity_type: 'todo', display_name: 'Todo', fields: [], attributes: [], owner_task: null,
      reference_links: [{ key: 'project', entity_id: 'p1', display_name: 'Apollo', entity_type: 'project' }],
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    document.body.innerHTML = ''
  })

  it('renders nothing and requests nothing without a record', async () => {
    await renderChip(null)
    expect(chip()).toBeNull()
    expect(graphApi.fetchRecordGraphContext).not.toHaveBeenCalled()
    expect(graphApi.listAttributeDefinitions).not.toHaveBeenCalled()
  })

  it('shows how many fields are set and loads the record context for its type', async () => {
    await renderChip()
    expect(graphApi.fetchRecordGraphContext).toHaveBeenCalledWith('todo', 'todo-1')
    expect(graphApi.listAttributeDefinitions).toHaveBeenCalledWith('todo')
    expect(container.querySelector('.shared-graph-trigger-chip__count')!.textContent).toBe('2')
    expect(chip()!.getAttribute('aria-label')).toBe('Fields (2 set)')
    expect(chip()!.getAttribute('aria-expanded')).toBe('false')
  })

  it('stays quiet and disabled when the record has no graph entity yet', async () => {
    vi.mocked(graphApi.fetchRecordGraphContext).mockRejectedValue(new Error('offline'))
    await renderChip()
    expect(chip()!.disabled).toBe(true)
    expect(container.querySelector('.shared-graph-trigger-chip__count')).toBeNull()
  })

  it('opens the field editor in a popover, saves a value, reloads the count, and closes with Escape', async () => {
    await renderChip()
    await act(async () => { chip()!.click() })
    await flush()

    const popover = document.body.querySelector('.basil-anchored-popover')
    expect(popover).not.toBeNull()
    expect(popover!.textContent).toContain('Fields')
    expect(chip()!.getAttribute('aria-expanded')).toBe('true')
    const owner = popover!.querySelector<HTMLElement>('[data-attribute-key="owner"]')
    expect(owner).not.toBeNull()
    expect(popover!.querySelector('[data-attribute-key="raw"]')).toBeNull()
    expect(popover!.querySelector('[data-attribute-key="locked"]')).toBeNull()

    vi.mocked(graphApi.fetchRecordGraphContext).mockResolvedValue(context([attribute('region', 'EMEA'), attribute('owner', 'Sam')], [edge('project')]))
    const input = owner!.querySelector<HTMLInputElement>('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Sam')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    await flush()

    expect(graphApi.setGraphEntityAttribute).toHaveBeenCalledWith('e1', { attr_key: 'owner', value: 'Sam', value_type: 'text' })
    await vi.waitFor(() => expect(container.querySelector('.shared-graph-trigger-chip__count')!.textContent).toBe('3'))

    await act(async () => {
      document.body.querySelector('.basil-anchored-popover')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('.basil-anchored-popover')).toBeNull()
    expect(chip()!.getAttribute('aria-expanded')).toBe('false')
  })
})
