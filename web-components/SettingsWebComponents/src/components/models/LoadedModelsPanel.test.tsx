// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LoadedModelsPanel } from './LoadedModelsPanel'
import { createLoadedModelsClient, type LoadedModelsClient, type LoadedModelsSnapshot } from '../../services/models/loadedModelsClient'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const QWEN = { cache_key: '/m/Qwen.gguf', name: 'Qwen', engine: 'llama_cpp', size_gb: 5.9, context_tokens: 32768 }
const SNAPSHOT: LoadedModelsSnapshot = { models: [QWEN], available_gb: 3.2, total_gb: 16 }
const EMPTY: LoadedModelsSnapshot = { models: [], available_gb: 9, total_gb: 16 }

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
})

async function mount(client: LoadedModelsClient) {
  await act(async () => {
    root.render(<LoadedModelsPanel client={client} />)
  })
}

describe('LoadedModelsPanel', () => {
  it('lists each loaded model with its size, context and free memory', async () => {
    await mount({ list: vi.fn().mockResolvedValue(SNAPSHOT), unload: vi.fn() })
    expect(container.textContent).toContain('Qwen')
    expect(container.textContent).toContain('5.9 GB · 32K context · GGUF')
    expect(container.textContent).toContain('3.2 GB of 16 GB is free')
  })

  it('says so when nothing is loaded', async () => {
    await mount({ list: vi.fn().mockResolvedValue(EMPTY), unload: vi.fn() })
    expect(container.textContent).toContain('No local models are loaded right now.')
  })

  it('unloads a model and shows the refreshed list', async () => {
    const list = vi.fn().mockResolvedValueOnce(SNAPSHOT).mockResolvedValueOnce(EMPTY)
    const unload = vi.fn().mockResolvedValue(undefined)
    await mount({ list, unload })

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Unload Qwen"]')!.click()
    })

    expect(unload).toHaveBeenCalledWith('/m/Qwen.gguf')
    expect(container.textContent).toContain('No local models are loaded right now.')
  })

  it('shows the reason when the list cannot be read or an unload fails', async () => {
    await mount({ list: vi.fn().mockRejectedValue(new Error('Basil could not reach the model service.')), unload: vi.fn() })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Basil could not reach the model service.')

    const list = vi.fn().mockResolvedValue(SNAPSHOT)
    const unload = vi.fn().mockRejectedValue(new Error('That model is not loaded.'))
    act(() => root.unmount())
    root = createRoot(container)
    await mount({ list, unload })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Unload Qwen"]')!.click()
    })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('That model is not loaded.')
  })
})

describe('createLoadedModelsClient', () => {
  it('reads the loaded models and posts the key to unload', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(SNAPSHOT), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ unloaded: true }), { status: 200 }))
    const client = createLoadedModelsClient('http://127.0.0.1:8000', fetchImpl as unknown as typeof fetch)

    expect(await client.list()).toEqual(SNAPSHOT)
    await client.unload('/m/Qwen.gguf')

    expect(fetchImpl.mock.calls[0][0]).toBe('http://127.0.0.1:8000/models/memory/loaded')
    expect(fetchImpl.mock.calls[1][0]).toBe('http://127.0.0.1:8000/models/memory/unload')
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ cache_key: '/m/Qwen.gguf' })
  })

  it('turns a network failure and a backend detail into plain messages', async () => {
    const down = createLoadedModelsClient('', vi.fn().mockRejectedValue(new TypeError('fetch failed')) as unknown as typeof fetch)
    await expect(down.list()).rejects.toThrow('could not reach the model service')

    const missing = createLoadedModelsClient('', vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: 'That model is not loaded.' }), { status: 404 })) as unknown as typeof fetch)
    await expect(missing.unload('x')).rejects.toThrow('That model is not loaded.')
  })
})
