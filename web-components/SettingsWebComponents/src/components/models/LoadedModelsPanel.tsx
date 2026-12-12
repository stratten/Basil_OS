import { useCallback, useEffect, useRef, useState } from 'react'
import { settingsLoadedModelsClient, type LoadedModelsClient, type LoadedModelsSnapshot } from '../../services/models/loadedModelsClient'

function formatTokens(tokens: number | null): string {
  if (tokens === null) return ''
  return tokens >= 1000 ? `${Math.round(tokens / 1024)}K context` : `${tokens} context`
}

function engineLabel(engine: string): string {
  return engine === 'mlx' ? 'MLX' : 'GGUF'
}

/** The local models Basil holds in memory right now, with a button to release each one and free memory without restarting Basil. */
export function LoadedModelsPanel({ client }: { client?: LoadedModelsClient } = {}) {
  const activeClient = useRef(client ?? settingsLoadedModelsClient()).current
  const [snapshot, setSnapshot] = useState<LoadedModelsSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [unloading, setUnloading] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    try {
      setSnapshot(await activeClient.list())
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not read the loaded models.')
    } finally {
      setIsLoading(false)
    }
  }, [activeClient])

  useEffect(() => {
    void refresh()
  }, [refresh])

  async function unload(cacheKey: string) {
    setUnloading(cacheKey)
    setError(null)
    let failure: string | null = null
    try {
      await activeClient.unload(cacheKey)
    } catch (caught) {
      failure = caught instanceof Error ? caught.message : 'Could not unload that model.'
    }
    setUnloading(null)
    await refresh()
    // The refreshed list must not hide why the unload failed.
    if (failure) setError(failure)
  }

  return (
    <section className="models-settings-vision-section" aria-labelledby="models-settings-loaded-heading">
      <h2 id="models-settings-loaded-heading">Loaded Models</h2>
      <p className="models-settings-loaded-summary">
        {snapshot && snapshot.available_gb !== null && snapshot.total_gb !== null
          ? `${snapshot.available_gb} GB of ${snapshot.total_gb} GB is free on this Mac right now. Unloading a model frees the memory it holds, and Basil loads it again the next time it is needed.`
          : 'Unloading a model frees the memory it holds, and Basil loads it again the next time it is needed.'}
      </p>
      {isLoading && !snapshot ? (
        <p className="models-settings-status-info" role="status">Checking which models are loaded...</p>
      ) : snapshot && snapshot.models.length === 0 ? (
        <p className="models-settings-empty">No local models are loaded right now.</p>
      ) : (
        <ul className="models-settings-list" aria-label="Loaded local models">
          {(snapshot?.models ?? []).map((model) => (
            <li key={model.cache_key} className="models-settings-row models-settings-loaded-row">
              <span className="models-settings-row-name">{model.name}</span>
              <span className="models-settings-row-size">
                {[`${model.size_gb} GB`, formatTokens(model.context_tokens), engineLabel(model.engine)].filter(Boolean).join(' · ')}
              </span>
              <button
                type="button"
                className="secondary-button"
                disabled={unloading !== null}
                onClick={() => void unload(model.cache_key)}
                aria-label={unloading === model.cache_key ? `Unloading ${model.name}` : `Unload ${model.name}`}
              >
                {unloading === model.cache_key ? 'Unloading...' : 'Unload'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="models-settings-status-error" role="alert">{error}</p>}
    </section>
  )
}
