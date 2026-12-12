import { postToSwiftHandler } from '@shared/swiftBridge'
import type { DateTimeNativeEvent, DateTimeSettingsFields } from '../types'

type OutgoingDateTimeMessage =
  | { type: 'reactReady'; protocolVersion: 1 }
  | ({ type: 'updateDateDisplaySettings'; requestId: string } & Partial<DateTimeSettingsFields>)

declare global {
  interface Window {
    basilDateTimeSettings?: {
      onEvent: (event: DateTimeNativeEvent) => void
    }
  }
}

type EventHandler = (event: DateTimeNativeEvent) => void

let queuedEvents: DateTimeNativeEvent[] = []
let liveHandler: EventHandler | null = null

function dispatch(event: DateTimeNativeEvent) {
  if (liveHandler) {
    liveHandler(event)
    return
  }
  queuedEvents.push(event)
}

window.basilDateTimeSettings = { onEvent: dispatch }

export function onDateTimeEvent(handler: EventHandler): () => void {
  liveHandler = handler
  const events = queuedEvents
  queuedEvents = []
  events.forEach((event) => handler(event))
  return () => {
    if (liveHandler === handler) liveHandler = null
  }
}

function postMessage(message: OutgoingDateTimeMessage) {
  postToSwiftHandler('basilDateTimeSettingsBridge', message)
}

function requestId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function notifyDateTimeSettingsReady() {
  postMessage({ type: 'reactReady', protocolVersion: 1 })
}

/** Asks the host to change one or more of the Date & Time settings; a field left out is left as it is. Returns the request id the host's intent result will carry. */
export function updateDateDisplaySettings(update: Partial<DateTimeSettingsFields>): string {
  const id = requestId('updateDateDisplaySettings')
  postMessage({ type: 'updateDateDisplaySettings', requestId: id, ...update })
  return id
}
