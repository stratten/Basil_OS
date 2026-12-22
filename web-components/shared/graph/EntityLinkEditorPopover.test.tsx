// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import EntityLinkEditorPopover from './EntityLinkEditorPopover'
import * as graphApi from './entityGraphApi'
import type { EntityTypeDefinition } from './types'

vi.mock('./entityGraphApi', () => ({
  createGraphEdge: vi.fn(),
  listEntityTypeDefinitions: vi.fn(),
  resolveGraphEntity: vi.fn(),
  searchGraphEntities: vi.fn(),
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root

function definition(overrides: Partial<EntityTypeDefinition>): EntityTypeDefinition {
  return {
    type_key: 'topic',
    label: 'Topic',
    plural_label: 'Topics',
    description: '',
    icon_hint: 'tag',
    is_hub: true,
    default_layout: 'table',
    is_builtin: false,
    status: 'active',
    ...overrides,
  }
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function renderWithTypes(types: EntityTypeDefinition[] | Error) {
  vi.mocked(graphApi.listEntityTypeDefinitions).mockImplementation(() => (types instanceof Error ? Promise.reject(types) : Promise.resolve(types)))
  vi.mocked(graphApi.searchGraphEntities).mockResolvedValue([])
  await act(async () => {
    root.render(<EntityLinkEditorPopover sourceEntityId="meeting-1" onLinked={vi.fn()} onClose={vi.fn()} />)
  })
  await flush()
  const input = container.querySelector('input[aria-label="Search or type new entity name"]') as HTMLInputElement
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, 'Acme Corp')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await flush()
}

function createButton(): HTMLButtonElement {
  return Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.startsWith('Create')) as HTMLButtonElement
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe('EntityLinkEditorPopover create and link types', () => {
  it('creates the entity as the first of the user\'s own conceptual types, never a fixed default', async () => {
    await renderWithTypes([
      definition({ type_key: 'todo', label: 'To-Do', is_hub: false, is_builtin: true }),
      definition({ type_key: 'client', label: 'Client' }),
      definition({ type_key: 'topic', label: 'Topic', is_builtin: true }),
      definition({ type_key: 'project', label: 'Project', status: 'archived' }),
    ])
    vi.mocked(graphApi.resolveGraphEntity).mockResolvedValue({ id: 'entity-new' } as never)
    vi.mocked(graphApi.createGraphEdge).mockResolvedValue({} as never)

    expect(container.textContent).toContain('Client')
    const button = createButton()
    expect(button.disabled).toBe(false)
    await act(async () => {
      button.click()
    })
    await flush()

    expect(graphApi.resolveGraphEntity).toHaveBeenCalledWith({ entity_type: 'client', display_name: 'Acme Corp' })
    expect(graphApi.createGraphEdge).toHaveBeenCalledWith(expect.objectContaining({ from_entity_id: 'meeting-1', to_entity_id: 'entity-new' }))
  })

  it('does not offer types the user does not have, and cannot create when there are none', async () => {
    await renderWithTypes([definition({ type_key: 'todo', label: 'To-Do', is_hub: false, is_builtin: true })])
    expect(container.textContent).not.toContain('Matter')
    expect(container.textContent).not.toContain('Initiative')
    expect(container.textContent).not.toContain('Account')
    expect(container.textContent).toContain('There are no entity types to create this as.')
    expect(createButton().disabled).toBe(true)
    await act(async () => {
      createButton().click()
    })
    expect(graphApi.resolveGraphEntity).not.toHaveBeenCalled()
  })

  it('cannot create when the types could not be loaded, and still lets the user link to an existing entity', async () => {
    await renderWithTypes(new Error('offline'))
    expect(createButton().disabled).toBe(true)
    expect(container.textContent).toContain('No matching entities found.')
  })
})
