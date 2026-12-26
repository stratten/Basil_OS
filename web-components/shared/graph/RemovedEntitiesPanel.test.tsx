// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import RemovedEntitiesPanel from './RemovedEntitiesPanel'
import * as graphApi from './entityGraphApi'

vi.mock('./entityGraphApi', () => ({ listRemovedEntities: vi.fn(), restoreEntityToPensieve: vi.fn() }))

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
  vi.clearAllMocks()
})

function removed(id: string, entityType: string, name: string) {
  return { entity_id: id, entity_type: entityType, display_name: name, summary: '', removed_at: '2026-03-04T05:06:07Z' }
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function mount(onRestored?: () => void) {
  await act(async () => {
    root.render(<RemovedEntitiesPanel entityType="topic" typeLabel="topic" onRestored={onRestored} />)
  })
  await flush()
}

const rows = () => Array.from(container.querySelectorAll('.removed-entities__row'))

describe('RemovedEntitiesPanel', () => {
  it('draws nothing when nothing of this type was removed', async () => {
    vi.mocked(graphApi.listRemovedEntities).mockResolvedValue([removed('c1', 'contact', 'Somebody')])
    await mount()
    expect(container.firstChild).toBeNull()
  })

  it('lists only the removed items of its own type, each with a Restore button', async () => {
    vi.mocked(graphApi.listRemovedEntities).mockResolvedValue([removed('t1', 'topic', 'Old budget'), removed('c1', 'contact', 'Somebody'), removed('t2', 'topic', 'Stale plan')])
    await mount()
    expect(rows().map((row) => row.querySelector('.removed-entities__name')?.textContent)).toEqual(['Old budget', 'Stale plan'])
    expect(container.querySelector('[aria-label="Restore Old budget"]')).not.toBeNull()
    expect(container.textContent).toContain('Removed from Pensieve')
  })

  it('restores an item, reloads the list, and tells the host', async () => {
    vi.mocked(graphApi.listRemovedEntities)
      .mockResolvedValueOnce([removed('t1', 'topic', 'Old budget')])
      .mockResolvedValueOnce([])
    vi.mocked(graphApi.restoreEntityToPensieve).mockResolvedValue({ restored: true } as never)
    const onRestored = vi.fn()
    await mount(onRestored)
    await act(async () => { (container.querySelector('[aria-label="Restore Old budget"]') as HTMLButtonElement).click() })
    await flush()
    expect(graphApi.restoreEntityToPensieve).toHaveBeenCalledWith('t1')
    expect(onRestored).toHaveBeenCalledTimes(1)
    expect(container.firstChild).toBeNull()
  })

  it('keeps the item listed and says why when the restore fails', async () => {
    vi.mocked(graphApi.listRemovedEntities).mockResolvedValue([removed('t1', 'topic', 'Old budget')])
    vi.mocked(graphApi.restoreEntityToPensieve).mockRejectedValue(new Error('The graph is busy.'))
    const onRestored = vi.fn()
    await mount(onRestored)
    await act(async () => { (container.querySelector('[aria-label="Restore Old budget"]') as HTMLButtonElement).click() })
    await flush()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('The graph is busy.')
    expect(rows()).toHaveLength(1)
    expect(onRestored).not.toHaveBeenCalled()
  })

  it('says so when the list cannot be loaded', async () => {
    vi.mocked(graphApi.listRemovedEntities).mockRejectedValue(new Error('offline'))
    await mount()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('offline')
    expect(rows()).toHaveLength(0)
  })
})
