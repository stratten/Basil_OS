import { useEffect, useState } from 'react'
import type { ModelProviderGroup } from '../types'

export interface SystemCapabilities {
  platform: string
  arch: string
  supports_mlx: boolean
  supports_llama_cpp: boolean
  supports_onnxruntime: boolean
  supports_faster_whisper: boolean
  supports_kokoro_mlx: boolean
  supports_kokoro_onnx: boolean
  supports_applescript: boolean
  supports_mac_contacts: boolean
  supports_playwright_cdp: boolean
  preferred_llm_backends: string[]
  preferred_asr_backends: string[]
  preferred_tts_backends: string[]
}

const DEFAULT_CAPABILITIES: SystemCapabilities = {
  platform: 'darwin',
  arch: 'arm64',
  supports_mlx: true,
  supports_llama_cpp: true,
  supports_onnxruntime: true,
  supports_faster_whisper: true,
  supports_kokoro_mlx: true,
  supports_kokoro_onnx: true,
  supports_applescript: true,
  supports_mac_contacts: true,
  supports_playwright_cdp: false,
  preferred_llm_backends: ['mlx', 'llama_cpp'],
  preferred_asr_backends: ['mlx_whisper', 'parakeet_onnx', 'faster_whisper'],
  preferred_tts_backends: ['kokoro_mlx', 'kokoro_onnx'],
}

export async function fetchSystemCapabilities(
  baseUrl?: string,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): Promise<SystemCapabilities> {
  const root = baseUrl ?? window.basilSettingsConfig?.apiBaseUrl ?? ''
  if (!root) {
    return DEFAULT_CAPABILITIES
  }
  try {
    const response = await fetchImpl(`${root}/system/capabilities`)
    if (!response.ok) return DEFAULT_CAPABILITIES
    const body = (await response.json()) as Partial<SystemCapabilities>
    return {
      ...DEFAULT_CAPABILITIES,
      ...body,
    }
  } catch {
    return DEFAULT_CAPABILITIES
  }
}

export function filterModelGroupsByCapabilities(
  groups: ModelProviderGroup[],
  capabilities: Pick<SystemCapabilities, 'supports_mlx'>,
): ModelProviderGroup[] {
  if (capabilities.supports_mlx) {
    return groups
  }
  return groups
    .map((group) => ({
      ...group,
      models: group.models.filter((model) => (model.format ?? '').toUpperCase() !== 'MLX'),
    }))
    .filter((group) => group.models.length > 0)
}

export function useSystemCapabilities(): SystemCapabilities {
  const [capabilities, setCapabilities] = useState<SystemCapabilities>(DEFAULT_CAPABILITIES)
  useEffect(() => {
    let active = true
    void fetchSystemCapabilities().then((caps) => {
      if (active) setCapabilities(caps)
    })
    return () => {
      active = false
    }
  }, [])
  return capabilities
}
