import { describe, expect, it, vi } from 'vitest'
import { fetchSystemCapabilities, filterModelGroupsByCapabilities } from './systemCapabilitiesClient'
import type { ModelProviderGroup } from '../types'

describe('systemCapabilitiesClient', () => {
  it('filters out MLX-only models on non-MLX platforms while preserving GGUF and ONNX models', () => {
    const groups: ModelProviderGroup[] = [
      {
        provider: 'Qwen',
        models: [
          { id: 'qwen-mlx', modelType: 'Qwen', variantId: 'mlx', name: 'Qwen MLX', capabilities: ['reasoning'], size: 4_000_000_000, format: 'MLX', statusKind: 'downloadable' },
          { id: 'qwen-gguf', modelType: 'Qwen', variantId: 'gguf', name: 'Qwen GGUF', capabilities: ['reasoning'], size: 4_000_000_000, format: 'GGUF', statusKind: 'downloadable' },
        ],
      },
      {
        provider: 'AppleMLXOnly',
        models: [
          { id: 'only-mlx', modelType: 'Apple', variantId: 'mlx', name: 'Only MLX', capabilities: ['reasoning'], size: 2_000_000_000, format: 'MLX', statusKind: 'downloadable' },
        ],
      },
    ]

    const winFiltered = filterModelGroupsByCapabilities(groups, { supports_mlx: false })
    expect(winFiltered).toHaveLength(1)
    expect(winFiltered[0].provider).toBe('Qwen')
    expect(winFiltered[0].models.map((m) => m.id)).toEqual(['qwen-gguf'])

    const macFiltered = filterModelGroupsByCapabilities(groups, { supports_mlx: true })
    expect(macFiltered).toHaveLength(2)
  })

  it('fetches /system/capabilities and merges platform flags cleanly', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        platform: 'win32',
        arch: 'x64',
        supports_mlx: false,
        supports_mac_contacts: false,
        supports_applescript: false,
      }),
    })
    const caps = await fetchSystemCapabilities('http://127.0.0.1:8000', mockFetch as unknown as typeof fetch)
    expect(mockFetch).toHaveBeenCalledWith('http://127.0.0.1:8000/system/capabilities')
    expect(caps.platform).toBe('win32')
    expect(caps.supports_mlx).toBe(false)
    expect(caps.supports_mac_contacts).toBe(false)
  })
})
