// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { dismissPanel, notifyRendererReady, openExternalUrl, registerInitHandler, registerStateHandler, sendHostCommand, voiceModePanelBridgeProtocolVersion } from './bridge'
import { INITIAL_HOST_STATE, type InitMessage } from '../types'
import { publishVoiceMeter } from '../app/voiceMeterStore'

vi.mock('../app/voiceMeterStore', () => ({ publishVoiceMeter: vi.fn() }))

const init: InitMessage = {
  theme: {
    backgroundPrimary: '#ffffff',
    backgroundSecondary: '#f5f5f7',
    primary: '#0a84ff',
    textPrimary: '#000000',
    textSecondary: '#333333',
  },
  fonts: { fontFamily: 'Arial', fontFamilyMedium: 'Arial', fontFamilyBold: 'Arial' },
  apiBaseUrl: 'http://127.0.0.1:9000',
  wsUrl: 'ws://127.0.0.1:9000/ws',
  state: INITIAL_HOST_STATE,
}

describe('voice mode panel bridge', () => {
  afterEach(() => {
    delete window.webkit
  })

  it('buffers the init message until React registers', () => {
    window.basilVoiceModePanel?.onInit(init)
    const handler = vi.fn()

    registerInitHandler(handler)

    expect(handler).toHaveBeenCalledWith(init)
  })

  it('hands host state updates to the registered handler', () => {
    const handler = vi.fn()
    registerStateHandler(handler)

    window.basilVoiceModePanel?.onState({ ...INITIAL_HOST_STATE, phase: 'listening' })

    expect(handler).toHaveBeenCalledWith({ ...INITIAL_HOST_STATE, phase: 'listening' })
  })

  it('hands each microphone level the host pushes to the meter store', () => {
    window.basilVoiceModePanel?.onMeter(0.3)

    expect(publishVoiceMeter).toHaveBeenCalledWith(0.3)
  })

  it('does not throw if it is loaded outside a native web view', () => {
    expect(() => dismissPanel()).not.toThrow()
    expect(() => notifyRendererReady()).not.toThrow()
    expect(() => sendHostCommand({ type: 'start' })).not.toThrow()
  })

  it('sends native messages with the supported protocol version', () => {
    const postMessage = vi.fn()
    window.webkit = { messageHandlers: { voiceModePanelBridge: { postMessage } } }

    dismissPanel()
    sendHostCommand({ type: 'setRouteOverride', value: 'headphones' })

    expect(postMessage).toHaveBeenNthCalledWith(1, { type: 'dismiss', protocolVersion: voiceModePanelBridgeProtocolVersion })
    expect(postMessage).toHaveBeenNthCalledWith(2, {
      type: 'setRouteOverride',
      value: 'headphones',
      protocolVersion: voiceModePanelBridgeProtocolVersion,
    })
  })

  it('hands a link to the Mac to open', () => {
    const postMessage = vi.fn()
    window.webkit = { messageHandlers: { voiceModePanelBridge: { postMessage } } }

    openExternalUrl('https://example.com/report')

    expect(postMessage).toHaveBeenCalledWith({ type: 'openExternalUrl', url: 'https://example.com/report', protocolVersion: voiceModePanelBridgeProtocolVersion })
  })
})
