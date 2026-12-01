import { vi } from 'vitest'
import type { VoiceBusEvent } from '../types'
import type { VoiceEventSocket } from '../services/voiceWebSocket'

type Liveness = 'connecting' | 'live' | 'stale' | 'disconnected'
type Connection = 'connecting' | 'open' | 'closed'

/** A stand-in for the shared event bus connection. A test pushes events and connection changes through it, and can see who is listening. */
export class FakeSocket implements VoiceEventSocket {
  readonly connect = vi.fn<(url: string) => void>()
  readonly disconnect = vi.fn<() => void>()
  handlers: Array<(event: VoiceBusEvent) => void> = []
  connectHandlers: Array<() => void> = []
  connectionHandlers: Array<(state: Connection) => void> = []
  livenessHandlers: Array<(state: Liveness) => void> = []

  subscribe(handler: (event: VoiceBusEvent) => void) {
    this.handlers.push(handler)
    return () => { this.handlers = this.handlers.filter((item) => item !== handler) }
  }

  onConnect(handler: () => void) {
    this.connectHandlers.push(handler)
    return () => { this.connectHandlers = this.connectHandlers.filter((item) => item !== handler) }
  }

  subscribeConnectionState(handler: (state: Connection) => void) {
    this.connectionHandlers.push(handler)
    handler('closed')
    return () => { this.connectionHandlers = this.connectionHandlers.filter((item) => item !== handler) }
  }

  subscribeLiveness(handler: (state: Liveness) => void) {
    this.livenessHandlers.push(handler)
    handler('connecting')
    return () => { this.livenessHandlers = this.livenessHandlers.filter((item) => item !== handler) }
  }

  emit(event: VoiceBusEvent) {
    for (const handler of [...this.handlers]) handler(event)
  }

  open() {
    for (const handler of [...this.connectionHandlers]) handler('open')
    for (const handler of [...this.connectHandlers]) handler()
  }

  close() {
    for (const handler of [...this.connectionHandlers]) handler('closed')
  }

  setLiveness(state: Liveness) {
    for (const handler of [...this.livenessHandlers]) handler(state)
  }

  reset() {
    this.connect.mockClear()
    this.disconnect.mockClear()
  }
}
