import { useEffect, useRef, useState } from 'react'
import {
  deleteAppearanceTheme,
  notifyAppearanceThemesReady,
  onAppearanceThemesEvent,
  saveAppearanceTheme,
  updateAppearanceTheme,
} from '../services/appearance/appearanceThemesBridge'
import type { CustomAppearanceTheme, CustomAppearanceThemeInput } from '../types'

export type AppearanceThemeOperation = 'save' | 'update' | 'delete'

interface PendingThemeRequest {
  requestId: string
  operation: AppearanceThemeOperation
  onSuccess: () => void
}

export interface AppearanceThemesController {
  themes: CustomAppearanceTheme[]
  /** True once the saved themes have arrived, so an empty list can be told from one not loaded yet. */
  hasLoaded: boolean
  loadError: string | null
  pendingOperation: AppearanceThemeOperation | null
  errorMessage: string | null
  errorOperation: AppearanceThemeOperation | null
  saveTheme: (input: CustomAppearanceThemeInput, onSaved: () => void) => void
  updateTheme: (themeId: string, input: CustomAppearanceThemeInput, onUpdated: () => void) => void
  deleteTheme: (themeId: string, onDeleted: () => void) => void
  clearError: () => void
}

export function useAppearanceThemes(): AppearanceThemesController {
  const [themes, setThemes] = useState<CustomAppearanceTheme[]>([])
  const [hasLoaded, setHasLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [pendingOperation, setPendingOperation] = useState<AppearanceThemeOperation | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [errorOperation, setErrorOperation] = useState<AppearanceThemeOperation | null>(null)
  const pendingRequestRef = useRef<PendingThemeRequest | null>(null)

  useEffect(() => {
    const unsubscribe = onAppearanceThemesEvent((event) => {
      if (event.type === 'init' || event.type === 'snapshot') {
        setThemes(event.themes)
        setHasLoaded(true)
        setLoadError(null)
        return
      }
      if (event.type === 'loadError') {
        setLoadError(event.message)
        return
      }
      const pending = pendingRequestRef.current
      if (!pending || event.requestId !== pending.requestId) return
      pendingRequestRef.current = null
      setPendingOperation(null)
      if (event.status === 'error') {
        setErrorMessage(event.message ?? 'The theme request could not be completed.')
        setErrorOperation(pending.operation)
        return
      }
      setErrorMessage(null)
      setErrorOperation(null)
      pending.onSuccess()
    })
    notifyAppearanceThemesReady()
    return unsubscribe
  }, [])

  function begin(operation: AppearanceThemeOperation, requestId: string, onSuccess: () => void) {
    pendingRequestRef.current = { requestId, operation, onSuccess }
    setPendingOperation(operation)
  }

  function clearError() {
    setErrorMessage(null)
    setErrorOperation(null)
  }

  function saveTheme(input: CustomAppearanceThemeInput, onSaved: () => void) {
    if (pendingRequestRef.current) return
    clearError()
    begin('save', saveAppearanceTheme(input), onSaved)
  }

  function updateTheme(themeId: string, input: CustomAppearanceThemeInput, onUpdated: () => void) {
    if (pendingRequestRef.current) return
    clearError()
    begin('update', updateAppearanceTheme(themeId, input), onUpdated)
  }

  function deleteTheme(themeId: string, onDeleted: () => void) {
    if (pendingRequestRef.current) return
    clearError()
    begin('delete', deleteAppearanceTheme(themeId), onDeleted)
  }

  return { themes, hasLoaded, loadError, pendingOperation, errorMessage, errorOperation, saveTheme, updateTheme, deleteTheme, clearError }
}
