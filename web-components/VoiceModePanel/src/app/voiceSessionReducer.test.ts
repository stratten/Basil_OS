import { describe, expect, it } from 'vitest'
import type { ActionLine, FeedPhase, VoiceFeedEvent } from '../types'
import { liveFixture } from './testFixtures'
import { INITIAL_VOICE_SESSION_STATE, MAX_ACTIONS, MAX_ENTRIES_PER_TASK, MAX_OVERHEARD_LINES, MAX_PENDING_EVENTS, MAX_TRACKED_TASKS, MAX_TRANSCRIPT_LINES, voiceSessionReducer, type VoiceSessionAction, type VoiceSessionState } from './voiceSessionReducer'

const run = (state: VoiceSessionState, ...actions: VoiceSessionAction[]) => actions.reduce(voiceSessionReducer, state)
const hydrated = (revision = 0, overrides = {}) => run(INITIAL_VOICE_SESSION_STATE, { type: 'hydrate', live: liveFixture({ revision, active: false, ...overrides }) })
const phase = (revision: number, value: FeedPhase): VoiceFeedEvent => ({ event_type: 'voice_mode_phase', revision, phase: value })
const line = (revision: number, id: string, text = 'hello', role: 'user' | 'assistant' | 'overheard' = 'user'): VoiceFeedEvent => ({ event_type: 'voice_mode_line', revision, line: { id, role, text, at: revision } })
const action = (revision: number, id: string, extra: Partial<ActionLine> = {}, created = true): VoiceFeedEvent => ({
  event_type: 'voice_mode_action',
  revision,
  created,
  action: { id, label: id, status: 'working', at: revision, task_id: null, task_status: null, ...extra },
})
const event = (value: VoiceFeedEvent): VoiceSessionAction => ({ type: 'event', event: value })

describe('hydration', () => {
  it('replaces the state with what the backend reports and trusts it from then on', () => {
    const state = hydrated(4, { phase: 'thinking', transcript: [{ id: 'line-1', role: 'user', text: 'hi', at: 1 }] })
    expect(state.hydrated).toBe(true)
    expect(state.needsHydration).toBe(false)
    expect(state.live.revision).toBe(4)
    expect(state.live.phase).toBe('thinking')
  })

  it('ignores a snapshot older than the state it already holds', () => {
    const state = run(hydrated(5), event(phase(6, 'hearing')), { type: 'hydrate', live: liveFixture({ revision: 3, phase: 'idle' }) })
    expect(state.live.revision).toBe(6)
    expect(state.live.phase).toBe('hearing')
  })

  it('holds events that arrive before the first snapshot, and applies them in order after it', () => {
    const waiting = run(INITIAL_VOICE_SESSION_STATE, event(phase(7, 'speaking')), event(phase(6, 'thinking')), event(phase(3, 'hearing')))
    expect(waiting.live.revision).toBe(0)
    expect(waiting.pending).toHaveLength(3)

    const state = run(waiting, { type: 'hydrate', live: liveFixture({ revision: 5, phase: 'idle' }) })
    expect(state.live.revision).toBe(7)
    expect(state.live.phase).toBe('speaking')
    expect(state.pending).toEqual([])
    expect(state.needsHydration).toBe(false)
  })

  it('keeps the events behind a hole for the next snapshot', () => {
    const waiting = run(INITIAL_VOICE_SESSION_STATE, event(phase(6, 'thinking')), event(phase(9, 'speaking')))
    const state = run(waiting, { type: 'hydrate', live: liveFixture({ revision: 5 }) })
    expect(state.live.revision).toBe(6)
    expect(state.needsHydration).toBe(true)
    expect(state.pending.map((held) => held.revision)).toEqual([9])
  })

  it('bounds the events it holds', () => {
    const waiting = run(INITIAL_VOICE_SESSION_STATE, ...Array.from({ length: MAX_PENDING_EVENTS + 20 }, (_, index) => event(phase(index + 1, 'hearing'))))
    expect(waiting.pending).toHaveLength(MAX_PENDING_EVENTS)
    expect(waiting.pending[waiting.pending.length - 1].revision).toBe(MAX_PENDING_EVENTS + 20)
  })

  it('drops the remembered task activity when the session it described is no longer running', () => {
    const state = run(hydrated(1), { type: 'taskEntry', taskId: 't', entry: { type: 'step', content: 'x' } }, { type: 'hydrate', live: liveFixture({ revision: 2, active: false }) })
    expect(state.trails).toEqual({})
  })
})

describe('events in order', () => {
  it('applies each next revision and marks the session as running', () => {
    const state = run(hydrated(0), event(phase(1, 'hearing')), event(line(2, 'line-1', 'Summarize it')), event(action(3, 'c1')))
    expect(state.live).toMatchObject({ active: true, revision: 3, phase: 'hearing' })
    expect(state.live.transcript.map((entry) => entry.text)).toEqual(['Summarize it'])
    expect(state.live.actions.map((entry) => entry.id)).toEqual(['c1'])
  })

  it('drops an event at or below the current revision', () => {
    const base = run(hydrated(0), event(phase(1, 'hearing')), event(phase(2, 'thinking')))
    const state = run(base, event(phase(2, 'speaking')), event(phase(1, 'idle')))
    expect(state).toBe(base)
  })

  it('updates a line or action it already has instead of adding a second one', () => {
    const state = run(hydrated(0), event(line(1, 'line-1', 'one')), event(line(2, 'line-1', 'two')), event(action(3, 'c1')), event(action(4, 'c1', { status: 'done', task_id: 't1', task_status: 'processing' }, false)))
    expect(state.live.transcript.map((entry) => entry.text)).toEqual(['two'])
    expect(state.live.actions).toHaveLength(1)
    expect(state.live.actions[0]).toMatchObject({ status: 'done', task_id: 't1', task_status: 'processing' })
  })

  it('keeps only the newest lines and actions', () => {
    let state = hydrated(0)
    for (let index = 1; index <= MAX_TRANSCRIPT_LINES + 5; index += 1) state = run(state, event(line(index, `line-${index}`)))
    expect(state.live.transcript).toHaveLength(MAX_TRANSCRIPT_LINES)
    expect(state.live.transcript[0].id).toBe('line-6')
    state = hydrated(0)
    for (let index = 1; index <= MAX_ACTIONS + 5; index += 1) state = run(state, event(action(index, `a-${index}`)))
    expect(state.live.actions).toHaveLength(MAX_ACTIONS)
    expect(state.live.actions[0].id).toBe('a-6')
  })

  it('keeps only the newest overheard lines and never lets them push out the conversation', () => {
    let state = hydrated(0)
    state = run(state, event(line(1, 'line-1', 'What did I do?')), event(line(2, 'line-2', 'You had two meetings.', 'assistant')))
    for (let index = 3; index < MAX_OVERHEARD_LINES + 13; index += 1) state = run(state, event(line(index, `line-${index}`, `chatter ${index}`, 'overheard')))
    const overheard = state.live.transcript.filter((entry) => entry.role === 'overheard')
    expect(overheard).toHaveLength(MAX_OVERHEARD_LINES)
    expect(overheard[0].text).toBe(`chatter ${MAX_OVERHEARD_LINES + 13 - MAX_OVERHEARD_LINES}`)
    expect(state.live.transcript.slice(0, 2).map((entry) => entry.role)).toEqual(['user', 'assistant'])
  })

  it('tracks the question and the approvals, and removes an approval when it is resolved', () => {
    const approval = { approval_id: 'ap-1', summary: 'rm -rf build', reason: '', by_voice: false }
    const state = run(
      hydrated(0),
      event({ event_type: 'voice_mode_question', revision: 1, question: 'Stop it?' }),
      event({ event_type: 'voice_mode_approval', revision: 2, resolved: false, approval }),
      event({ event_type: 'voice_mode_approval', revision: 3, resolved: false, approval: { ...approval, by_voice: true } }),
    )
    expect(state.live.question).toBe('Stop it?')
    expect(state.live.approvals).toEqual([{ ...approval, by_voice: true }])
    const cleared = run(state, event({ event_type: 'voice_mode_question', revision: 4, question: null }), event({ event_type: 'voice_mode_approval', revision: 5, resolved: true, approval }))
    expect(cleared.live.question).toBeNull()
    expect(cleared.live.approvals).toEqual([])
  })

  it('shows an error phase as it arrives and carries long text through whole', () => {
    const long = 'y'.repeat(2000)
    const state = run(hydrated(0), event(line(1, 'line-1', long)), event(phase(2, 'error')))
    expect(state.live.phase).toBe('error')
    expect(state.live.transcript[0].text).toBe(long)
  })

  it('ends the session but keeps what it showed for review, and clears it when the next session begins', () => {
    const state = run(
      hydrated(0),
      event(line(1, 'line-1')),
      event({ event_type: 'voice_mode_question', revision: 2, question: 'Stop it?' }),
      { type: 'taskEntry', taskId: 't', entry: { type: 'step', content: 'x' } },
      event({ event_type: 'voice_mode_session_ended', revision: 3, reason: 'stopped' }),
    )
    expect(state.live).toMatchObject({ active: false, revision: 3, phase: 'idle', question: null, approvals: [] })
    expect(state.live.transcript.map((entry) => entry.id)).toEqual(['line-1'])
    expect(state.trails).toEqual({ t: [{ type: 'step', content: 'x' }] })
    expect(state.endedReason).toBe('stopped')
    expect(state.retained).toBe(true)
    const next = run(state, event(phase(4, 'hearing')))
    expect(next.endedReason).toBeNull()
    expect(next.retained).toBe(false)
    expect(next.live).toMatchObject({ active: true, transcript: [], actions: [] })
    expect(next.trails).toEqual({})
  })

  it('keeps a stopped session when the backend reports no session, and clears it when the backend reports a new one', () => {
    const stopped = run(hydrated(0), event(line(1, 'line-1')), event({ event_type: 'voice_mode_session_ended', revision: 2, reason: 'stopped' }))
    const reread = run(stopped, { type: 'hydrate', live: liveFixture({ revision: 2, active: false }) })
    expect(reread.live.transcript).toHaveLength(1)
    expect(reread.retained).toBe(true)
    const restarted = run(stopped, { type: 'hydrate', live: liveFixture({ revision: 5, active: true }) })
    expect(restarted.retained).toBe(false)
    expect(restarted.trails).toEqual({})
  })

  it('clears a stopped session on request and leaves a running one alone', () => {
    const stopped = run(hydrated(0), event(line(1, 'line-1')), event({ event_type: 'voice_mode_session_ended', revision: 2, reason: 'stopped' }))
    const cleared = run(stopped, { type: 'clear' })
    expect(cleared.live).toMatchObject({ active: false, revision: 2, transcript: [] })
    expect(cleared.retained).toBe(false)
    expect(cleared.hydrated).toBe(true)
    const running = run(hydrated(0), event(line(1, 'line-1')))
    expect(run(running, { type: 'clear' })).toBe(running)
  })
})

describe('gaps and lost connections', () => {
  it('asks to be hydrated again at a missed revision, holding that event and the ones after it', () => {
    const state = run(hydrated(5), event(phase(8, 'thinking')), event(phase(9, 'speaking')))
    expect(state.needsHydration).toBe(true)
    expect(state.live.revision).toBe(5)
    expect(state.pending.map((held) => held.revision)).toEqual([8, 9])
  })

  it('trusts nothing that arrives after the connection was lost until the state is read again', () => {
    const lost = run(hydrated(5), { type: 'connectionLost' }, event(phase(6, 'hearing')))
    expect(lost.needsHydration).toBe(true)
    expect(lost.live.phase).toBe('idle')
    const state = run(lost, { type: 'hydrate', live: liveFixture({ revision: 5 }) })
    expect(state.live.phase).toBe('hearing')
    expect(state.needsHydration).toBe(false)
  })

  it('does nothing about a lost connection before the first read', () => {
    expect(run(INITIAL_VOICE_SESSION_STATE, { type: 'connectionLost' })).toBe(INITIAL_VOICE_SESSION_STATE)
  })

  it('treats a missed end event as a stop: the session is over and what it showed is kept', () => {
    const state = run(hydrated(0), event(line(1, 'line-1')), { type: 'reset' })
    expect(state.live).toMatchObject({ active: false, revision: 1 })
    expect(state.live.transcript).toHaveLength(1)
    expect(state.retained).toBe(true)
    expect(state.hydrated).toBe(true)
    expect(run(hydrated(0), event(phase(1, 'hearing')), { type: 'reset' }).retained).toBe(false)
  })
})

describe('task activity', () => {
  it('keeps the latest entries of a task and replaces an entry that comes again with the same id', () => {
    let state = hydrated(0)
    for (let index = 0; index < MAX_ENTRIES_PER_TASK + 4; index += 1) state = run(state, { type: 'taskEntry', taskId: 't1', entry: { id: `e${index}`, type: 'step', content: `step ${index}` } })
    expect(state.trails.t1).toHaveLength(MAX_ENTRIES_PER_TASK)
    state = run(state, { type: 'taskEntry', taskId: 't1', entry: { id: `e${MAX_ENTRIES_PER_TASK + 3}`, type: 'step', content: 'revised' } })
    expect(state.trails.t1[state.trails.t1.length - 1].content).toBe('revised')
    expect(state.trails.t1).toHaveLength(MAX_ENTRIES_PER_TASK)
  })

  it('forgets the task that has been quiet longest when too many are tracked', () => {
    let state = hydrated(0)
    for (let index = 0; index < MAX_TRACKED_TASKS + 3; index += 1) state = run(state, { type: 'taskEntry', taskId: `t${index}`, entry: { type: 'step', content: 'x' } })
    expect(Object.keys(state.trails)).toHaveLength(MAX_TRACKED_TASKS)
    expect(state.trails.t0).toBeUndefined()
    state = run(state, { type: 'taskEntry', taskId: 't3', entry: { type: 'step', content: 'y' } })
    expect(Object.keys(state.trails).pop()).toBe('t3')
  })
})
