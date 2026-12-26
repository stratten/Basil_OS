// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  notifyPhoneControlSettingsReady,
  onPhoneControlEvent,
  requestChoosePhoneControlFolder,
  requestConfirmPhonePairing,
  requestConnectDropbox,
  requestConnectGoogleDrive,
  requestDenyPhonePairing,
  requestDisconnectDropbox,
  requestDisconnectGoogleDrive,
  requestRevokePhoneDevice,
  requestStartPhonePairing,
  requestStopPhonePairing,
  requestUpdatePhoneControlSettings,
} from './phoneControlBridge'

let postMessage: ReturnType<typeof vi.fn>

beforeEach(() => {
  postMessage = vi.fn()
  window.webkit = { messageHandlers: { basilPhoneControlSettingsBridge: { postMessage } } }
})

describe('phoneControlBridge', () => {
  it('sends reactReady with protocolVersion 1', () => {
    notifyPhoneControlSettingsReady()
    expect(postMessage).toHaveBeenCalledWith({ type: 'reactReady', protocolVersion: 1 })
  })

  it('sends each intent with a fresh request id and returns that id', () => {
    const ids = [
      requestUpdatePhoneControlSettings({ enabled: true }),
      requestChoosePhoneControlFolder(),
      requestStartPhonePairing('confirm'),
      requestStopPhonePairing(),
      requestConfirmPhonePairing('r1'),
      requestDenyPhonePairing('r2'),
      requestRevokePhoneDevice('p1', 'Pat'),
      requestConnectDropbox(),
      requestDisconnectDropbox(),
      requestConnectGoogleDrive(),
      requestDisconnectGoogleDrive(),
    ]
    expect(new Set(ids).size).toBe(ids.length)
    expect(postMessage.mock.calls.map(([message]) => message)).toEqual([
      { type: 'requestUpdateSettings', requestId: ids[0], patch: { enabled: true } },
      { type: 'requestChooseFolder', requestId: ids[1] },
      { type: 'requestStartPairing', requestId: ids[2], trustLevel: 'confirm' },
      { type: 'requestStopPairing', requestId: ids[3] },
      { type: 'requestConfirmPairing', requestId: ids[4], pairingRequestId: 'r1' },
      { type: 'requestDenyPairing', requestId: ids[5], pairingRequestId: 'r2' },
      { type: 'requestRevokeDevice', requestId: ids[6], peerId: 'p1', displayName: 'Pat' },
      { type: 'requestConnectDropbox', requestId: ids[7] },
      { type: 'requestDisconnectDropbox', requestId: ids[8] },
      { type: 'requestConnectGoogleDrive', requestId: ids[9] },
      { type: 'requestDisconnectGoogleDrive', requestId: ids[10] },
    ])
  })

  it('queues events until a handler subscribes, then delivers live events', () => {
    window.basilPhoneControlSettings!.onEvent({ type: 'loadError', message: 'early' })
    const seen: string[] = []
    const unsubscribe = onPhoneControlEvent((event) => void seen.push(event.type === 'loadError' ? event.message : event.type))
    window.basilPhoneControlSettings!.onEvent({ type: 'loadError', message: 'live' })
    expect(seen).toEqual(['early', 'live'])
    unsubscribe()
    window.basilPhoneControlSettings!.onEvent({ type: 'loadError', message: 'later' })
    const after: string[] = []
    onPhoneControlEvent((event) => void after.push(event.type))()
    expect(seen).toEqual(['early', 'live'])
    expect(after).toEqual(['loadError'])
  })
})
