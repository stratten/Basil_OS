import { ReconnectingWebSocket } from '@shared/websocket/reconnectingWebSocket'
import type { VoiceBusEvent } from '../types'

/** What the panel needs from the shared event bus. The real client satisfies it, and a test supplies a fake. */
export interface VoiceEventSocket {
  connect(url: string): void
  disconnect(): void
  subscribe(handler: (event: VoiceBusEvent) => void): () => void
  onConnect(handler: () => void): () => void
  subscribeLiveness(handler: (state: 'connecting' | 'live' | 'stale' | 'disconnected') => void): () => void
  subscribeConnectionState(handler: (state: 'connecting' | 'open' | 'closed') => void): () => void
}

/** The panel is open while Voice Mode is in use, and a restarted backend answers again within seconds, so a reconnect waits a fixed two seconds instead of ramping up. */
class VoiceWebSocket extends ReconnectingWebSocket<VoiceBusEvent> {
  constructor() {
    super({ initialReconnectDelayMs: 2000, maxReconnectDelayMs: 2000, logLabel: '[VoiceMode WS]' })
  }
}

export const wsManager: VoiceEventSocket = new VoiceWebSocket()
