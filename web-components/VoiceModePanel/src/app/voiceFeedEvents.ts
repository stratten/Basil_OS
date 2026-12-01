import type { VoiceFeedEvent } from '../types'

export const STATUS_CHANGED_EVENT = 'voice_mode_status_changed'

const FEED_EVENT_TYPES: ReadonlySet<string> = new Set<VoiceFeedEvent['event_type']>([
  'voice_mode_phase',
  'voice_mode_line',
  'voice_mode_action',
  'voice_mode_question',
  'voice_mode_approval',
  'voice_mode_session_ended',
])

export function isVoiceFeedEvent(event: { event_type: string }): event is VoiceFeedEvent {
  return FEED_EVENT_TYPES.has(event.event_type)
}
