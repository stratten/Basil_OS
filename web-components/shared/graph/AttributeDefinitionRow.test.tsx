// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import AttributeDefinitionRow, { deleteConfirmation } from './AttributeDefinitionRow'
import * as graphApi from './entityGraphApi'
import type { AttributeDefinition } from './types'

vi.mock('./entityGraphApi', () => ({
  deleteAttributeDefinition: vi.fn(),
  fetchAttributeDefinitionUsage: vi.fn(),
  updateAttributeDefinition: vi.fn(),
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root

function definition(overrides: Partial<AttributeDefinition> = {}): AttributeDefinition {
  return { id: 'def-1', entity_type: null, key: 'matter', label: 'Matter', value_type: 'entity_ref', description: '', is_builtin: true, is_protected: false, ui_editable: true, ui_filterable: true, ...overrides }
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function renderRow(def: AttributeDefinition) {
  const onChanged = vi.fn()
  const onError = vi.fn()
  await act(async () => {
    root.render(<AttributeDefinitionRow definition={def} busy={false} onChanged={onChanged} onError={onError} />)
  })
  return { onChanged, onError }
}

function button(label: string): HTMLButtonElement {
  // The delete control is an icon, so it is found by its accessible name; the rest by their text.
  const match = Array.from(container.querySelectorAll('button')).find((node) => (label === 'Delete' ? node.getAttribute('aria-label') === 'Delete Matter' : node.textContent === label))
  if (!match) throw new Error(`No button ${label}`)
  return match
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.mocked(graphApi.updateAttributeDefinition).mockResolvedValue(definition())
  vi.mocked(graphApi.deleteAttributeDefinition).mockResolvedValue(true)
  vi.mocked(graphApi.fetchAttributeDefinitionUsage).mockResolvedValue({ entity_count: 3 })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe('AttributeDefinitionRow', () => {
  it('marks only a protected field as built-in and gives it no delete button', async () => {
    await renderRow(definition({ key: 'priority', label: 'Priority', is_protected: true }))
    expect(container.textContent).toContain('Built-in')
    expect(container.querySelector('button[aria-label^="Delete "]')).toBeNull()
    // The slot stays, so a protected field's switches line up with the rows that can be deleted.
    expect(container.querySelector('.attribute-definition-row__delete-slot')).not.toBeNull()
  })

  it('lets a legacy built-in field that is no longer seeded be deleted, without the built-in label', async () => {
    await renderRow(definition())
    expect(container.textContent).not.toContain('Built-in')
    expect(button('Delete')).toBeTruthy()
    expect(button('Delete').querySelector('svg')).not.toBeNull()
    expect(button('Delete').textContent).toBe('')
  })

  it('falls back to the built-in flag when an older backend does not say which fields are protected', async () => {
    await renderRow(definition({ is_protected: undefined, is_builtin: true }))
    expect(container.textContent).toContain('Built-in')
  })

  it('saves each switch on its own', async () => {
    const { onChanged } = await renderRow(definition())
    await act(async () => container.querySelector<HTMLInputElement>('input[aria-label="Matter: editable in sidebars"]')!.click())
    await flush()
    expect(graphApi.updateAttributeDefinition).toHaveBeenCalledWith('def-1', { ui_editable: false })
    await act(async () => container.querySelector<HTMLInputElement>('input[aria-label="Matter: available as a filter"]')!.click())
    await flush()
    expect(graphApi.updateAttributeDefinition).toHaveBeenCalledWith('def-1', { ui_filterable: false })
    expect(onChanged).toHaveBeenCalledTimes(2)
  })

  it('names how many records use the field before deleting, and deletes only after confirmation', async () => {
    const { onChanged } = await renderRow(definition())
    await act(async () => button('Delete').click())
    await flush()
    expect(container.querySelector('[role="alertdialog"]')?.textContent).toContain('3 records use it')
    expect(graphApi.deleteAttributeDefinition).not.toHaveBeenCalled()
    await act(async () => button('Delete field').click())
    await flush()
    expect(graphApi.deleteAttributeDefinition).toHaveBeenCalledWith('def-1')
    expect(onChanged).toHaveBeenCalledWith('Removed field "Matter".')
  })

  it('cancels a delete without calling the backend', async () => {
    await renderRow(definition())
    await act(async () => button('Delete').click())
    await flush()
    await act(async () => button('Cancel').click())
    expect(container.querySelector('[role="alertdialog"]')).toBeNull()
    expect(graphApi.deleteAttributeDefinition).not.toHaveBeenCalled()
  })

  it('reports a failed save instead of swallowing it', async () => {
    vi.mocked(graphApi.updateAttributeDefinition).mockRejectedValue(new Error('Backend said no'))
    const { onError, onChanged } = await renderRow(definition())
    await act(async () => container.querySelector<HTMLInputElement>('input[aria-label="Matter: editable in sidebars"]')!.click())
    await flush()
    expect(onError).toHaveBeenCalledWith('Backend said no')
    expect(onChanged).not.toHaveBeenCalled()
  })
})

describe('deleteConfirmation', () => {
  it('words zero, one, and many records', () => {
    const def = definition({ label: 'Project' })
    expect(deleteConfirmation(def, 0)).toBe('Delete the field "Project"? No records use it.')
    expect(deleteConfirmation(def, 1)).toContain('1 record uses it.')
    expect(deleteConfirmation(def, 12)).toContain('12 records use it.')
  })
})
