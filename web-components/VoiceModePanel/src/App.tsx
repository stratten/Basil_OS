import { useEffect, useMemo, useRef, useState } from 'react'
import { BackendLivenessBanner } from '@shared/status/BackendLivenessBanner'
import { BasilWindowChrome } from '@shared/windowChrome/BasilWindowChrome'
import { applyHostFonts, applyHostTheme } from './app/themeBootstrap'
import { useVoiceFeed } from './app/useVoiceFeed'
import { useVoiceMode } from './app/useVoiceMode'
import { ambientBlockerText, canStartVoiceMode, isAmbient } from './app/voiceModeText'
import { Body, Card } from './components/Card'
import { DownloadCard } from './components/DownloadCard'
import { FooterControls } from './components/FooterControls'
import { FeedPane } from './components/feed/FeedPane'
import { PhaseOrb } from './components/feed/PhaseOrb'
import { SettingsDrawer } from './components/SettingsDrawer'
import { collapsePanel, dismissPanel, expandPanel, minimizePanel, notifyRendererReady, registerInitHandler, registerStateHandler, registerThemeHandler } from './services/bridge'
import { createVoiceModeApi } from './services/voiceModeApi'
import { wsManager } from './services/voiceWebSocket'
import { INITIAL_HOST_STATE, type FontConfig, type HostState, type ThemeConfig } from './types'

function applyTheme(theme: ThemeConfig, fonts: FontConfig) {
  applyHostTheme(theme)
  applyHostFonts(fonts)
}

export default function App() {
  const [isReady, setIsReady] = useState(false)
  const [apiBaseUrl, setApiBaseUrl] = useState<string | null>(null)
  const [wsUrl, setWsUrl] = useState<string | null>(null)
  const [host, setHost] = useState<HostState>(INITIAL_HOST_STATE)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const rendererReadyWasSent = useRef(false)

  useEffect(() => {
    registerInitHandler((config) => {
      applyTheme(config.theme, config.fonts)
      setApiBaseUrl(config.apiBaseUrl)
      setWsUrl(config.wsUrl)
      setHost(config.state)
      setIsReady(true)
    })
    registerThemeHandler(applyTheme)
    registerStateHandler(setHost)
    if (!rendererReadyWasSent.current) {
      rendererReadyWasSent.current = true
      notifyRendererReady()
    }
  }, [])

  const api = useMemo(() => (apiBaseUrl ? createVoiceModeApi(apiBaseUrl) : null), [apiBaseUrl])
  const controller = useVoiceMode(api, host, wsManager)
  const { status, statusError } = controller
  const { feed, clearFeed } = useVoiceFeed(api, wsManager, status?.session_active === true)
  const startable = canStartVoiceMode(host, status, controller.busy)
  /** Closing the window is what clears a stopped session that was kept for review. */
  const closeWindow = () => {
    clearFeed()
    dismissPanel()
  }

  // The hooks above subscribe first, so the first events and the first connection are never missed.
  useEffect(() => {
    if (!wsUrl) return undefined
    wsManager.connect(wsUrl)
    return () => wsManager.disconnect()
  }, [wsUrl])

  if (!isReady) return <div className="basil-webkit-window-frame vm-placeholder" />

  const installed = status?.pack.state === 'installed'
  const ambientBlockers = status && isAmbient(status) && !status.capabilities.ambient_allowed ? ambientBlockerText(status) : null

  return (
    <BasilWindowChrome title="Voice Mode" onClose={closeWindow} onMinimize={minimizePanel} onCollapse={collapsePanel} onExpand={expandPanel}>
      <div className="vm-body-column">
        <BackendLivenessBanner socket={wsManager} />
        <PhaseOrb host={host} status={status} phase={feed.live.phase} />
        {controller.actionMessage && <p className="vm-error" role="alert">{controller.actionMessage}</p>}
        {statusError && status && <p className="vm-error" role="alert">Status could not be refreshed: {statusError}</p>}
        {ambientBlockers && <p className="vm-notice">Ambient is unavailable: {ambientBlockers} Choose Wake word in Settings to start Voice Mode.</p>}
        <main className="vm-content" role="main">
          {status ? (
            installed ? (
              <FeedPane feed={feed} host={host} status={status} onOpenTask={controller.openTask} onStart={startable ? controller.start : null} />
            ) : (
              <DownloadCard status={status} controller={controller} running={false} />
            )
          ) : statusError ? (
            <Card title="Voice Mode is unavailable">
              <Body>{statusError}</Body>
              <div className="vm-actions">
                <button type="button" className="vm-button" onClick={() => void controller.refresh()}>Try Again</button>
              </div>
            </Card>
          ) : (
            <p className="vm-loading" role="status">Loading…</p>
          )}
        </main>
        {status && installed && <SettingsDrawer open={settingsOpen} host={host} status={status} controller={controller} />}
        <FooterControls
          host={host}
          status={status}
          controller={controller}
          settingsOpen={settingsOpen}
          onToggleSettings={() => setSettingsOpen((open) => !open)}
        />
      </div>
    </BasilWindowChrome>
  )
}
