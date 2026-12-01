import { INACTIVE_LIVE_SESSION, type ActionLine, type LiveSession, type TaskActivityEntry, type TranscriptLine, type VoiceFeedEvent } from '../types'

export const MAX_TRANSCRIPT_LINES = 40
/** Matches the backend: only the latest few overheard lines are kept, so room chatter never pushes the conversation out. */
export const MAX_OVERHEARD_LINES = 5
export const MAX_ACTIONS = 30
export const MAX_APPROVALS = 5
export const MAX_PENDING_EVENTS = 200
export const MAX_TRACKED_TASKS = 8
export const MAX_ENTRIES_PER_TASK = 12

/** What the live feed shows. It is only ever changed by this reducer, so every rule about revisions lives in one place. */
export interface VoiceSessionState {
  live: LiveSession
  /** False until the first hydration from `/voice-mode/live` has been applied. */
  hydrated: boolean
  /** True after a missing revision was seen: the state cannot be trusted until it is hydrated again. */
  needsHydration: boolean
  /** Events that arrived while the state could not be trusted, applied in order after the next hydration. */
  pending: VoiceFeedEvent[]
  /** The recent activity of each agent task, by task id, oldest task first. */
  trails: Record<string, TaskActivityEntry[]>
  /** Why the session ended, until the next session begins. */
  endedReason: string | null
  /** True while the feed is a stopped session kept on screen for review. The next session, or closing the window, clears it. */
  retained: boolean
}

export type VoiceSessionAction =
  | { type: 'hydrate'; live: LiveSession }
  | { type: 'event'; event: VoiceFeedEvent }
  | { type: 'taskEntry'; taskId: string; entry: TaskActivityEntry }
  | { type: 'connectionLost' }
  | { type: 'reset' }
  | { type: 'clear' }

export const INITIAL_VOICE_SESSION_STATE: VoiceSessionState = {
  live: INACTIVE_LIVE_SESSION,
  hydrated: false,
  needsHydration: false,
  pending: [],
  trails: {},
  endedReason: null,
  retained: false,
}

function upsertById<T>(items: T[], next: T, idOf: (item: T) => string, limit: number): T[] {
  const id = idOf(next)
  const index = items.findIndex((item) => idOf(item) === id)
  if (index >= 0) return items.map((item, position) => (position === index ? next : item))
  const grown = [...items, next]
  return grown.length > limit ? grown.slice(grown.length - limit) : grown
}

/** The newest overheard lines and every other line, in their original order. */
function withoutStaleOverheard(transcript: TranscriptLine[]): TranscriptLine[] {
  const overheard = transcript.filter((line) => line.role === 'overheard')
  if (overheard.length <= MAX_OVERHEARD_LINES) return transcript
  const dropped = new Set(overheard.slice(0, overheard.length - MAX_OVERHEARD_LINES).map((line) => line.id))
  return transcript.filter((line) => !dropped.has(line.id))
}

/** The change one event makes to the live state, without its revision. A session that sends events is a running session. */
function applyEvent(live: LiveSession, event: VoiceFeedEvent): LiveSession {
  switch (event.event_type) {
    case 'voice_mode_phase':
      return { ...live, active: true, phase: event.phase }
    case 'voice_mode_line':
      return { ...live, active: true, transcript: withoutStaleOverheard(upsertById(live.transcript, event.line, (line) => line.id, MAX_TRANSCRIPT_LINES)) }
    case 'voice_mode_action':
      return { ...live, active: true, actions: upsertById<ActionLine>(live.actions, event.action, (action) => action.id, MAX_ACTIONS) }
    case 'voice_mode_question':
      return { ...live, active: true, question: event.question }
    case 'voice_mode_approval':
      return {
        ...live,
        active: true,
        approvals: event.resolved
          ? live.approvals.filter((approval) => approval.approval_id !== event.approval.approval_id)
          : upsertById(live.approvals, event.approval, (approval) => approval.approval_id, MAX_APPROVALS),
      }
    case 'voice_mode_session_ended':
      return stoppedSession(live)
  }
}

/** A session that is over keeps what was said and done, so it can be reviewed. What is still waiting for an answer is gone with it. */
function stoppedSession(live: LiveSession): LiveSession {
  return { ...live, active: false, phase: 'idle', question: null, approvals: [] }
}

/** Applies one event if it is the next revision. An event at or below the state's revision is already included and is dropped. A revision that skips ahead means something was missed, so the state asks to be hydrated again. */
function applyInOrder(state: VoiceSessionState, event: VoiceFeedEvent): VoiceSessionState {
  const revision = state.live.revision
  if (event.revision <= revision) return state
  if (event.revision > revision + 1) return { ...state, needsHydration: true, pending: capped([...state.pending, event]) }
  if (event.event_type === 'voice_mode_session_ended') {
    return { ...state, live: { ...applyEvent(state.live, event), revision: event.revision }, endedReason: event.reason, retained: true }
  }
  // The first event of a new session clears the stopped one that was kept for review.
  const base = state.retained ? { ...INACTIVE_LIVE_SESSION, revision } : state.live
  const live = { ...applyEvent(base, event), revision: event.revision }
  return { ...state, live, trails: state.retained ? {} : state.trails, endedReason: null, retained: false }
}

function hasContent(live: LiveSession): boolean {
  return live.transcript.length > 0 || live.actions.length > 0
}

function capped(events: VoiceFeedEvent[]): VoiceFeedEvent[] {
  return events.length > MAX_PENDING_EVENTS ? events.slice(events.length - MAX_PENDING_EVENTS) : events
}

function replayPending(state: VoiceSessionState): VoiceSessionState {
  const queued = [...state.pending].sort((first, second) => first.revision - second.revision)
  let next: VoiceSessionState = { ...state, pending: [], needsHydration: false }
  for (let index = 0; index < queued.length; index += 1) {
    const event = queued[index]
    if (event.revision <= next.live.revision) continue
    // Still a hole after the hydration: keep this event and every later one for the next time.
    if (event.revision > next.live.revision + 1) return { ...next, needsHydration: true, pending: capped(queued.slice(index)) }
    next = applyInOrder(next, event)
  }
  return next
}

function withTaskEntry(trails: Record<string, TaskActivityEntry[]>, taskId: string, entry: TaskActivityEntry): Record<string, TaskActivityEntry[]> {
  const existing = trails[taskId] ?? []
  const entries = entry.id ? upsertById(existing, entry, (candidate) => candidate.id ?? '', MAX_ENTRIES_PER_TASK) : [...existing, entry].slice(-MAX_ENTRIES_PER_TASK)
  // The task that just changed moves to the end, so the oldest task is the one dropped when there are too many.
  const ordered: Record<string, TaskActivityEntry[]> = Object.fromEntries([...Object.entries(trails).filter(([id]) => id !== taskId), [taskId, entries]])
  const ids = Object.keys(ordered)
  if (ids.length <= MAX_TRACKED_TASKS) return ordered
  const keep = new Set(ids.slice(ids.length - MAX_TRACKED_TASKS))
  return Object.fromEntries(Object.entries(ordered).filter(([id]) => keep.has(id)))
}

export function voiceSessionReducer(state: VoiceSessionState, action: VoiceSessionAction): VoiceSessionState {
  switch (action.type) {
    case 'hydrate': {
      // A snapshot older than what the state already holds can arrive after a newer one, so it is ignored once the state is trusted.
      if (state.hydrated && !state.needsHydration && action.live.revision < state.live.revision) return state
      // A stopped session kept for review stays when the backend, which has already forgotten it, is read again.
      if (!action.live.active && state.retained) {
        return replayPending({ ...state, live: { ...state.live, revision: Math.max(state.live.revision, action.live.revision) }, hydrated: true })
      }
      const startsNew = action.live.active && state.retained
      return replayPending({
        ...state,
        live: action.live,
        hydrated: true,
        retained: false,
        endedReason: action.live.active ? null : state.endedReason,
        trails: action.live.active ? (startsNew ? {} : state.trails) : {},
      })
    }
    case 'event':
      if (!state.hydrated || state.needsHydration) {
        return { ...state, pending: capped([...state.pending, action.event]) }
      }
      return applyInOrder(state, action.event)
    case 'taskEntry':
      return { ...state, trails: withTaskEntry(state.trails, action.taskId, action.entry) }
    case 'connectionLost':
      // Events may be missed while the socket is down, so nothing arriving later can be trusted until the state is read again.
      return state.hydrated ? { ...state, needsHydration: true } : state
    case 'reset':
      // The end event was missed. The session is over, but what it showed is kept for review like any other stopped session.
      return { ...state, live: stoppedSession(state.live), retained: hasContent(state.live) }
    case 'clear':
      // A running session is never cleared by closing the window.
      if (state.live.active) return state
      return { ...INITIAL_VOICE_SESSION_STATE, live: { ...INACTIVE_LIVE_SESSION, revision: state.live.revision }, hydrated: state.hydrated }
  }
}
