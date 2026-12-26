import { postToSwiftHandler } from '@shared/swiftBridge'
import type { PhoneControlNativeEvent, PhoneControlSettingsPatch } from '../types'

type OutgoingPhoneControlMessage =
  | { type: 'reactReady'; protocolVersion: 1 }
  | { type: 'requestUpdateSettings'; requestId: string; patch: PhoneControlSettingsPatch }
  | { type: 'requestChooseFolder'; requestId: string }
  | { type: 'requestStartPairing'; requestId: string; trustLevel: 'confirm' | 'folder_access' }
  | { type: 'requestStopPairing'; requestId: string }
  | { type: 'requestConfirmPairing'; requestId: string; pairingRequestId: string }
  | { type: 'requestDenyPairing'; requestId: string; pairingRequestId: string }
  | { type: 'requestRevokeDevice'; requestId: string; peerId: string; displayName: string }
  | { type: 'requestConnectDropbox'; requestId: string }
  | { type: 'requestDisconnectDropbox'; requestId: string }
  | { type: 'requestConnectGoogleDrive'; requestId: string }
  | { type: 'requestDisconnectGoogleDrive'; requestId: string }

declare global {
  interface Window {
    basilPhoneControlSettings?: {
      onEvent: (event: PhoneControlNativeEvent) => void
    }
  }
}

type EventHandler = (event: PhoneControlNativeEvent) => void

let queuedEvents: PhoneControlNativeEvent[] = []
let liveHandler: EventHandler | null = null

function dispatch(event: PhoneControlNativeEvent) {
  if (liveHandler) {
    liveHandler(event)
    return
  }
  queuedEvents.push(event)
}

window.basilPhoneControlSettings = { onEvent: dispatch }

export function onPhoneControlEvent(handler: EventHandler): () => void {
  liveHandler = handler
  const events = queuedEvents
  queuedEvents = []
  events.forEach(handler)
  return () => {
    if (liveHandler === handler) liveHandler = null
  }
}

function postMessage(message: OutgoingPhoneControlMessage) {
  postToSwiftHandler('basilPhoneControlSettingsBridge', message)
}

function requestId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function notifyPhoneControlSettingsReady() {
  postMessage({ type: 'reactReady', protocolVersion: 1 })
}

export function requestUpdatePhoneControlSettings(patch: PhoneControlSettingsPatch): string {
  const id = requestId('updatePhoneControlSettings')
  postMessage({ type: 'requestUpdateSettings', requestId: id, patch })
  return id
}

export function requestChoosePhoneControlFolder(): string {
  const id = requestId('choosePhoneControlFolder')
  postMessage({ type: 'requestChooseFolder', requestId: id })
  return id
}

export function requestStartPhonePairing(trustLevel: 'confirm' | 'folder_access'): string {
  const id = requestId('startPhonePairing')
  postMessage({ type: 'requestStartPairing', requestId: id, trustLevel })
  return id
}

export function requestStopPhonePairing(): string {
  const id = requestId('stopPhonePairing')
  postMessage({ type: 'requestStopPairing', requestId: id })
  return id
}

export function requestConfirmPhonePairing(pairingRequestId: string): string {
  const id = requestId('confirmPhonePairing')
  postMessage({ type: 'requestConfirmPairing', requestId: id, pairingRequestId })
  return id
}

export function requestDenyPhonePairing(pairingRequestId: string): string {
  const id = requestId('denyPhonePairing')
  postMessage({ type: 'requestDenyPairing', requestId: id, pairingRequestId })
  return id
}

export function requestRevokePhoneDevice(peerId: string, displayName: string): string {
  const id = requestId('revokePhoneDevice')
  postMessage({ type: 'requestRevokeDevice', requestId: id, peerId, displayName })
  return id
}

export function requestConnectDropbox(): string {
  const id = requestId('connectDropbox')
  postMessage({ type: 'requestConnectDropbox', requestId: id })
  return id
}

export function requestDisconnectDropbox(): string {
  const id = requestId('disconnectDropbox')
  postMessage({ type: 'requestDisconnectDropbox', requestId: id })
  return id
}

export function requestConnectGoogleDrive(): string {
  const id = requestId('connectGoogleDrive')
  postMessage({ type: 'requestConnectGoogleDrive', requestId: id })
  return id
}

export function requestDisconnectGoogleDrive(): string {
  const id = requestId('disconnectGoogleDrive')
  postMessage({ type: 'requestDisconnectGoogleDrive', requestId: id })
  return id
}
