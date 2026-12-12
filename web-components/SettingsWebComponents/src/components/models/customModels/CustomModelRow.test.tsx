// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CustomModelRow } from './CustomModelRow'
import type { CustomModelSummary } from '../../../types'

const MLX_MODEL: CustomModelSummary = {
  modelId: 'qwen-mlx', displayName: 'Qwen MLX', handler: 'mlx', isLocal: true,
  baseUrl: null, modelIdentifier: null, modelPath: '/Users/test/.basil/models/qwen-mlx',
  downloadUrl: 'https://huggingface.co/mlx-community/Qwen3-8B-4bit',
  contextWindow: 40960, maxOutputTokens: 4096, requiresAuth: false, capabilities: ['reasoning'],
  features: [], toolRendering: null, toolCallFormat: null, serverType: null, description: null,
  fileSize: null, fileSizeHuman: '4.6 GB', needsDownload: false,
}

const GGUF_MODEL: CustomModelSummary = {
  ...MLX_MODEL, modelId: 'phi3', displayName: 'Phi 3', handler: 'llama_cpp',
  modelPath: '/Users/test/phi3.gguf', downloadUrl: 'https://huggingface.co/microsoft/Phi-3-mini-4k-instruct-gguf',
}

let container: HTMLElement
let root: Root
let onDelete: (deleteFiles: boolean, clearHFCache: boolean) => void

function renderRow(model: CustomModelSummary) {
  act(() => {
    root.render(
      <ul>
        <CustomModelRow
          model={model} isDeleting={false} isDownloading={false} liveDownload={null} connectionTestResult={null}
          onEdit={vi.fn()} onDelete={onDelete} onDownload={vi.fn()} onTestConnection={vi.fn()}
        />
      </ul>
    )
  })
}

function openDeleteConfirmation() {
  act(() => { container.querySelector<HTMLButtonElement>('button[aria-label="Delete model"]')!.click() })
}

beforeEach(() => {
  onDelete = vi.fn()
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe('CustomModelRow', () => {
  it('labels an MLX model and shows its folder', () => {
    renderRow(MLX_MODEL)

    expect(container.querySelector('.custom-models-row-handler-badge')?.textContent).toBe('Local MLX Model')
    expect(container.querySelector('.custom-models-row-location')?.textContent).toBe('/Users/test/.basil/models/qwen-mlx')
  })

  it('keeps the GGUF label', () => {
    renderRow(GGUF_MODEL)

    expect(container.querySelector('.custom-models-row-handler-badge')?.textContent).toBe('Local GGUF Model')
  })

  it('does not offer to clear the HuggingFace cache for an MLX model, and explains which folders are removed', () => {
    renderRow(MLX_MODEL)
    openDeleteConfirmation()

    expect(container.textContent).not.toContain('Also clear HuggingFace cache')
    expect(container.textContent).toContain("only when it is inside Basil's models folder")
    act(() => { container.querySelector<HTMLButtonElement>('.custom-models-delete-confirm-button')!.click() })
    expect(onDelete).toHaveBeenCalledWith(true, false)
  })

  it('still offers the HuggingFace cache option for a downloaded GGUF model', () => {
    renderRow(GGUF_MODEL)
    openDeleteConfirmation()

    expect(container.textContent).toContain('Also clear HuggingFace cache')
    expect(container.textContent).not.toContain("only when it is inside Basil's models folder")
  })
})
