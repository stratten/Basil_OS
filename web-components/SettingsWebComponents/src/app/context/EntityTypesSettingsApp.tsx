import { useEffect } from 'react'
import EntitySchemaManager from '@shared/graph/EntitySchemaManager'
import { setSharedGraphApiBaseUrl } from '@shared/graph/entityGraphApi'

declare global {
  interface Window {
    basilSettingsConfig?: { apiBaseUrl?: string }
  }
}

export function EntityTypesSettingsApp() {
  const apiBaseUrl = window.basilSettingsConfig?.apiBaseUrl?.trim() || 'http://127.0.0.1:8000'
  setSharedGraphApiBaseUrl(apiBaseUrl)

  useEffect(() => {
    setSharedGraphApiBaseUrl(window.basilSettingsConfig?.apiBaseUrl?.trim() || 'http://127.0.0.1:8000')
  }, [])

  return (
    <div className="entity-types-settings-shell">
      <p className="profile-settings-intro">
        Define custom entity types, fields, and hub categories shared across your Pensieve, tasks, meetings, and conversations.
      </p>
      <EntitySchemaManager surface="settings" />
    </div>
  )
}
