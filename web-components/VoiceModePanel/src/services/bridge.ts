import { createSwiftBridge } from '@shared/swiftBridge'
import { publishVoiceMeter } from '../app/voiceMeterStore'
import type { FontConfig, HostCommand, HostState, InitMessage, SwiftMessage, ThemeConfig } from '../types'

export const voiceModePanelBridgeProtocolVersion = 1

declare global {
  interface Window {
    basilVoiceModePanel?: {
      onInit: (config: InitMessage) => void
      onThemeChanged: (update: { theme: ThemeConfig; fonts: FontConfig }) => void
      onState: (state: HostState) => void
      onMeter: (level: number) => void
    }
  }
}

let initHandler: ((config: InitMessage) => void) | undefined
let themeHandler: ((theme: ThemeConfig, fonts: FontConfig) => void) | undefined
let stateHandler: ((state: HostState) => void) | undefined
let pendingInit: InitMessage | undefined

export function registerInitHandler(handler: (config: InitMessage) => void) {
  initHandler = handler
  if (pendingInit) {
    handler(pendingInit)
    pendingInit = undefined
  }
}

export function registerThemeHandler(handler: (theme: ThemeConfig, fonts: FontConfig) => void) {
  themeHandler = handler
}

export function registerStateHandler(handler: (state: HostState) => void) {
  stateHandler = handler
}

window.basilVoiceModePanel = {
  onInit(config) {
    if (initHandler) {
      initHandler(config)
      return
    }
    pendingInit = config
  },
  onThemeChanged(update) {
    themeHandler?.(update.theme, update.fonts)
  },
  onState(state) {
    stateHandler?.(state)
  },
  onMeter(level) {
    publishVoiceMeter(level)
  },
}

const swiftBridge = createSwiftBridge<SwiftMessage & { protocolVersion: number }>('voiceModePanelBridge')

function postToSwift(message: SwiftMessage) {
  swiftBridge.post({ ...message, protocolVersion: voiceModePanelBridgeProtocolVersion })
}

export function notifyRendererReady() {
  postToSwift({ type: 'rendererReady' })
}

export function dismissPanel() {
  postToSwift({ type: 'dismiss' })
}

/** Hand a link in what Basil wrote to the Mac to open, so the pane itself never navigates away. */
export function openExternalUrl(url: string) {
  postToSwift({ type: 'openExternalUrl', url })
}

export function minimizePanel() {
  postToSwift({ type: 'minimize' })
}

export function collapsePanel() {
  postToSwift({ type: 'collapse' })
}

export function expandPanel() {
  postToSwift({ type: 'expand' })
}

/** Asks the Mac app to do the one thing the browser cannot: run the microphone, speaker, and audio connection. */
export function sendHostCommand(command: HostCommand) {
  postToSwift(command)
}
