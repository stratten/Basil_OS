declare global {
  interface Window {
    basilSettingsConfig?: { apiBaseUrl?: string }
  }
}

export interface LoadedModel {
  cache_key: string
  name: string
  engine: string
  size_gb: number
  context_tokens: number | null
}

export interface LoadedModelsSnapshot {
  models: LoadedModel[]
  available_gb: number | null
  total_gb: number | null
}

export interface LoadedModelsClient {
  list(): Promise<LoadedModelsSnapshot>
  unload(cacheKey: string): Promise<void>
}

const UNREACHABLE_MESSAGE = 'Basil could not reach the model service. Please try again once Basil has finished starting.'

/** Reads and releases the local models Basil holds in memory, through the local backend at the address the app injects into this page. */
export function createLoadedModelsClient(baseUrl: string, fetchImpl: typeof fetch = (...args) => fetch(...args)): LoadedModelsClient {
  async function request(path: string, init?: RequestInit): Promise<Response> {
    let response: Response
    try {
      response = await fetchImpl(`${baseUrl}${path}`, init)
    } catch {
      throw new Error(UNREACHABLE_MESSAGE)
    }
    if (!response.ok) {
      let detail = ''
      try {
        const body = await response.json()
        detail = typeof body?.detail === 'string' ? body.detail : ''
      } catch {
        detail = ''
      }
      throw new Error(detail || `The model service answered with an error (${response.status}).`)
    }
    return response
  }

  return {
    async list() {
      return (await request('/models/memory/loaded')).json()
    },
    async unload(cacheKey) {
      await request('/models/memory/unload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cache_key: cacheKey }),
      })
    },
  }
}

export function settingsLoadedModelsClient(): LoadedModelsClient {
  return createLoadedModelsClient(window.basilSettingsConfig?.apiBaseUrl ?? '')
}
