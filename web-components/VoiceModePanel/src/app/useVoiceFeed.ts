import { useCallback, useEffect, useReducer, useRef } from 'react'
import { selectActivityTrail } from '@shared/status/activityText'
import type { VoiceModeApi } from '../services/voiceModeApi'
import type { VoiceEventSocket } from '../services/voiceWebSocket'
import type { TaskActivityEntry } from '../types'
import { isVoiceFeedEvent } from './voiceFeedEvents'
import { INITIAL_VOICE_SESSION_STATE, voiceSessionReducer, type VoiceSessionState } from './voiceSessionReducer'

/** Whether an entry from some task's progress says something a person can read, so a task that is not on screen never fills the state with raw detail. */
function isReadable(entry: TaskActivityEntry): boolean {
  return selectActivityTrail([entry], 1).length > 0
}

/**
 * The live conversation, kept current by the events Voice Mode publishes on the shared bus. It reads the whole state once when it connects, and from then on applies each event by its revision. After a gap, or after the connection was lost, it reads the whole state again. It never polls.
 */
export function useVoiceFeed(api: VoiceModeApi | null, socket: VoiceEventSocket, sessionActive: boolean): { feed: VoiceSessionState; clearFeed: () => void } {
  const [state, dispatch] = useReducer(voiceSessionReducer, INITIAL_VOICE_SESSION_STATE)
  const hydrating = useRef(false)
  const hydrateAgain = useRef(false)
  const liveActive = useRef(false)
  liveActive.current = state.live.active

  /** Reads `/voice-mode/live`. A request made while one is under way makes it read once more afterward. */
  const hydrate = useCallback(async () => {
    if (!api) return
    if (hydrating.current) {
      hydrateAgain.current = true
      return
    }
    hydrating.current = true
    try {
      do {
        hydrateAgain.current = false
        try {
          dispatch({ type: 'hydrate', live: await api.getLive() })
        } catch {
          // The liveness banner already says the service cannot be reached, and the feed keeps what it last showed.
        }
      } while (hydrateAgain.current)
    } finally {
      hydrating.current = false
    }
  }, [api])

  useEffect(() => {
    void hydrate()
    const stopEvents = socket.subscribe((event) => {
      if (isVoiceFeedEvent(event)) {
        dispatch({ type: 'event', event })
        return
      }
      const entry = (event as { timeline_entry?: TaskActivityEntry }).timeline_entry
      const taskId = (event as { agent_task_id?: string }).agent_task_id
      if (liveActive.current && typeof taskId === 'string' && taskId && entry && isReadable(entry)) {
        dispatch({ type: 'taskEntry', taskId, entry })
      }
    })
    const stopConnect = socket.onConnect(() => void hydrate())
    const stopState = socket.subscribeConnectionState((connection) => {
      if (connection === 'closed') dispatch({ type: 'connectionLost' })
    })
    return () => {
      stopEvents()
      stopConnect()
      stopState()
    }
  }, [hydrate, socket])

  useEffect(() => {
    if (state.needsHydration) void hydrate()
  }, [state.needsHydration, hydrate])

  // The status says the session is over, but the end event was missed.
  const wasActive = useRef(false)
  useEffect(() => {
    if (!sessionActive && wasActive.current && liveActive.current) dispatch({ type: 'reset' })
    wasActive.current = sessionActive
  }, [sessionActive])

  /** Empties a stopped session that was kept for review, which is what closing the window does. */
  const clearFeed = useCallback(() => dispatch({ type: 'clear' }), [])

  return { feed: state, clearFeed }
}
