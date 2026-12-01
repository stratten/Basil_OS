// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import App from './App'
import { FakeSocket } from './app/fakeSocket'
import { liveFixture, statusFixture } from './app/testFixtures'
import { publishVoiceMeter } from './app/voiceMeterStore'
import { INACTIVE_LIVE_SESSION, INITIAL_HOST_STATE, type ActionLine, type HostState, type InitMessage, type LiveSession, type VoiceBusEvent, type VoiceModeStatus } from './types'
import type { VoiceModeApi } from './services/voiceModeApi'
import { wsManager } from './services/voiceWebSocket'

const bridge = vi.hoisted(() => ({
  initHandler: undefined as ((config: InitMessage) => void) | undefined,
  stateHandler: undefined as ((state: HostState) => void) | undefined,
  sendHostCommand: vi.fn(),
}))

const apiState = vi.hoisted(() => ({ api: undefined as VoiceModeApi | undefined, live: undefined as LiveSession | undefined }))
const motion = vi.hoisted(() => ({ reduced: true }))

vi.mock('./services/bridge', () => ({
  registerInitHandler: (handler: (config: InitMessage) => void) => { bridge.initHandler = handler },
  registerThemeHandler: () => undefined,
  registerStateHandler: (handler: (state: HostState) => void) => { bridge.stateHandler = handler },
  notifyRendererReady: vi.fn(),
  dismissPanel: vi.fn(),
  minimizePanel: vi.fn(),
  collapsePanel: vi.fn(),
  expandPanel: vi.fn(),
  sendHostCommand: bridge.sendHostCommand,
  openExternalUrl: vi.fn(),
}))

vi.mock('./services/voiceModeApi', () => ({ createVoiceModeApi: () => apiState.api }))

vi.mock('@shared/motion/reducedMotion', () => ({ prefersReducedMotion: () => motion.reduced }))

vi.mock('@shared/bubble/AnimatedBubble', async () => {
  const { createElement } = await import('react')
  return { default: (props: { mode: string; baseColor?: string; accentColor?: string; audioLevel?: number }) => createElement('div', { 'data-testid': 'orb', 'data-mode': props.mode, 'data-base': props.baseColor, 'data-accent': props.accentColor, 'data-level': String(props.audioLevel ?? 0) }) }
})

vi.mock('./services/voiceWebSocket', async () => {
  const { FakeSocket: Socket } = await import('./app/fakeSocket')
  return { wsManager: new Socket() }
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const socket = wsManager as unknown as FakeSocket
const listening: HostState = { ...INITIAL_HOST_STATE, phase: 'listening' }
const config: InitMessage = {
  theme: { backgroundPrimary: '#ffffff', backgroundSecondary: '#f5f5f7', primary: '#0a84ff', textPrimary: '#000000', textSecondary: '#333333' },
  fonts: { fontFamily: 'Arial', fontFamilyMedium: 'Arial', fontFamilyBold: 'Arial' },
  apiBaseUrl: 'http://127.0.0.1:9000',
  wsUrl: 'ws://127.0.0.1:9000/ws',
  state: INITIAL_HOST_STATE,
}

let container: HTMLElement
let root: Root
let api: VoiceModeApi

function fakeApi(status: VoiceModeStatus): VoiceModeApi {
  return {
    getStatus: vi.fn(async () => status),
    getLive: vi.fn(async () => apiState.live ?? INACTIVE_LIVE_SESSION),
    openTask: vi.fn(async () => undefined),
    getReasoningModels: vi.fn(async () => []),
    updateSettings: vi.fn(async () => status.settings),
    installPack: vi.fn(async () => status.pack),
    removePack: vi.fn(async () => status.pack),
    deleteVoiceprint: vi.fn(async () => undefined),
    readShadowLog: vi.fn(async () => []),
    deleteShadowLog: vi.fn(async () => undefined),
    previewVoice: vi.fn(async () => new Blob()),
  }
}

async function open(status: VoiceModeStatus = statusFixture({ session_active: true }), host: HostState = listening) {
  api = fakeApi(status)
  apiState.api = api
  await act(async () => { root.render(<App />) })
  await act(async () => { bridge.initHandler!({ ...config, state: host }) })
}

/** Lets the page work until a state the test cares about is reached, a frame at a time, so a revealed line is checked once it has actually finished. */
async function untilTrue(check: () => boolean) {
  for (let attempt = 0; attempt < 80 && !check(); attempt += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)) })
  }
  expect(check()).toBe(true)
}

async function send(event: VoiceBusEvent) {
  await act(async () => { socket.emit(event) })
}

const phase = (revision: number, value: string) => ({ event_type: 'voice_mode_phase', revision, phase: value }) as VoiceBusEvent
const line = (revision: number, id: string, role: 'user' | 'assistant', text: string) => ({ event_type: 'voice_mode_line', revision, line: { id, role, text, at: revision } }) as VoiceBusEvent
const overheard = (revision: number, id: string, text: string, note: string) => ({ event_type: 'voice_mode_line', revision, line: { id, role: 'overheard', text, note, at: revision } }) as VoiceBusEvent
const action = (revision: number, entry: Partial<ActionLine> & { id: string }, created = true) =>
  ({ event_type: 'voice_mode_action', revision, created, action: { label: 'Looked up your tasks', status: 'working', at: revision, task_id: null, task_status: null, ...entry } }) as VoiceBusEvent
const pill = () => container.querySelector('.vm-pill')?.textContent
/** A turn reads as its speaker and its words, because the time under it depends on the locale. A tool call reads as its status and what it did. Anything else reads as its text. */
const rows = () => [...container.querySelectorAll('.vm-feed-list > li')].map((item) => {
  const bubble = item.querySelector('.conversation-message__bubble')
  if (bubble) return `${item.querySelector('.conversation-message--user') ? 'You' : 'Basil'}${(bubble.textContent ?? '').trim()}`
  const activity = item.querySelector('.vm-activity-label')
  if (activity) return `${item.querySelector('.vm-activity-status')?.textContent ?? ''}${activity.textContent}`
  return item.textContent ?? ''
})
const orb = () => container.querySelector('[data-testid="orb"]')!

beforeEach(() => {
  apiState.live = undefined
  motion.reduced = true
  socket.reset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  publishVoiceMeter(0)
})

describe('the live feed before anything is said', () => {
  it('says how to begin in wake word mode and when Voice Mode is off, and the ambient equivalent', async () => {
    await open(statusFixture({ session_active: true }), INITIAL_HOST_STATE)
    expect(container.querySelector('.vm-empty')?.textContent).toBe('Voice Mode is off. Press Start to begin.')
    await act(async () => { bridge.stateHandler!(listening) })
    expect(container.querySelector('.vm-empty')?.textContent).toBe('Say "Hey Basil" and ask for something.')
    act(() => { root.unmount() })
    root = createRoot(container)

    const base = statusFixture()
    await open(statusFixture({ session_active: true, settings: { ...base.settings, entry_mode: 'ambient' } }))
    expect(container.querySelector('.vm-empty')?.textContent).toContain('Just talk.')
  })

  it('reads the live state once when it opens and never asks again as events arrive', async () => {
    await open()
    const reads = api.getLive as ReturnType<typeof vi.fn>
    expect(reads).toHaveBeenCalledTimes(1)

    await send(phase(1, 'hearing'))
    await send(phase(2, 'idle'))
    expect(reads).toHaveBeenCalledTimes(1)
  })

  it('shows what a running session already holds, whole, when the window opens in the middle of it', async () => {
    motion.reduced = false
    apiState.live = liveFixture({
      revision: 5,
      transcript: [{ id: 'line-1', role: 'user', text: 'Summarize the standup notes', at: 1 }, { id: 'line-2', role: 'assistant', text: "I've started on it.", at: 3 }],
      actions: [{ id: 'a', label: 'Looked up your tasks', status: 'done', at: 2, task_id: null, task_status: null }],
    })
    await open()

    expect(rows()).toEqual(['YouSummarize the standup notes', 'DoneLooked up your tasks', "BasilI've started on it."])
  })
})

describe('the phase the session is in', () => {
  it('names each phase in the status line and moves the orb with it', async () => {
    await open()
    expect(pill()).toBe('Listening for "Hey Basil"')
    expect(orb().getAttribute('data-mode')).toBe('ambient')

    await send(phase(1, 'hearing'))
    expect(pill()).toBe('Hearing you')
    expect(orb().getAttribute('data-mode')).toBe('audioResponsive')

    await send(phase(2, 'checking'))
    expect(pill()).toBe('Checking whether that was for Basil…')
    expect(orb().getAttribute('data-mode')).toBe('processing')

    await send(phase(3, 'speaking'))
    expect(pill()).toBe('Speaking')
    expect(orb().getAttribute('data-mode')).toBe('processing')

    await send(phase(4, 'idle'))
    expect(pill()).toBe('Listening for "Hey Basil"')
  })

  it('colors the orb with the app state colors, never the brand blue', async () => {
    await open()
    const colors = () => [orb().getAttribute('data-base'), orb().getAttribute('data-accent')]
    expect(colors()).toEqual(['var(--ready-base)', 'var(--ready-accent)'])

    await send(phase(1, 'hearing'))
    expect(colors()).toEqual(['var(--recording-base)', 'var(--recording-accent)'])

    await send(phase(2, 'thinking'))
    expect(colors()).toEqual(['var(--processing-base)', 'var(--processing-accent)'])

    await send(phase(3, 'speaking'))
    expect(colors()).toEqual(['var(--processing-base)', 'var(--processing-accent)'])

    await send(phase(4, 'idle'))
    expect(colors()).toEqual(['var(--ready-base)', 'var(--ready-accent)'])
    expect(colors().join(' ')).not.toMatch(/--primary|--secondary/)
  })

  it('drives the orb from the microphone level only while the person is being heard', async () => {
    await open()
    await send(phase(1, 'hearing'))

    await act(async () => { publishVoiceMeter(0.6) })
    expect(orb().getAttribute('data-level')).toBe('0.6')

    await send(phase(2, 'thinking'))
    expect(orb().getAttribute('data-level')).toBe('0')
  })

  it('shows a placeholder for the person while they are heard, and a thinking row while Basil thinks', async () => {
    await open()
    await send(phase(1, 'hearing'))
    expect(rows()).toEqual(['You…'])

    await send(phase(2, 'transcribing'))
    expect(rows()).toEqual(['You…'])

    await send(phase(3, 'thinking'))
    expect(rows()).toEqual(['BasilThinking…'])
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1)

    await send(phase(4, 'idle'))
    expect(rows()).toEqual([])
  })

  it('never shows speech that was not for Basil as text, only the transient states', async () => {
    await open()
    await send(phase(1, 'hearing'))
    await send(phase(2, 'transcribing'))
    await send(phase(3, 'checking'))
    await send(phase(4, 'idle'))

    expect(rows()).toEqual([])
    expect(container.textContent).toContain('Say "Hey Basil" and ask for something.')
  })
})

describe('speech that was heard and passed over', () => {
  it('shows what was heard, exactly as transcribed, with the reason it was passed over, and not as a turn', async () => {
    await open()
    await send(phase(1, 'checking'))
    await send(overheard(2, 'line-1', 'What have they done in the past week?', "Heard, but it didn't sound like a request for Basil"))
    await send(phase(3, 'idle'))

    const row = container.querySelector('.vm-overheard')
    expect(row?.querySelector('.vm-overheard-text')?.textContent).toBe('\u201CWhat have they done in the past week?\u201D')
    expect(row?.querySelector('.vm-overheard-note')?.textContent).toBe("Heard, but it didn't sound like a request for Basil")
    expect(container.querySelector('.conversation-message')).toBeNull()
  })
})

describe('the rows of the feed', () => {
  it('adds what was said in order, and reveals a new line word by word until it is whole', async () => {
    motion.reduced = false
    await open()
    await send(line(1, 'line-1', 'user', 'Summarize the standup notes please'))

    await untilTrue(() => rows().join('|') === 'YouSummarize the standup notes please')
    await send(line(2, 'line-2', 'assistant', "I've started on it."))
    await untilTrue(() => rows().join('|') === "YouSummarize the standup notes please|BasilI've started on it.")
  })

  it('keeps a line that arrives twice as one row, and wraps a very long one', async () => {
    const long = 'x'.repeat(400)
    await open()
    await send(line(1, 'line-1', 'user', long))
    await send(line(1, 'line-1', 'user', long))

    expect(container.querySelectorAll('.conversation-message')).toHaveLength(1)
    expect(container.querySelector('.conversation-message__bubble')?.textContent?.trim()).toBe(long)
  })

  it('shows a tool call working, then done, and a failed one as not working', async () => {
    await open()
    await send(action(1, { id: 'c1', label: 'Looked up your tasks' }))
    expect(rows()).toEqual(['Working…Looked up your tasks'])

    await send(action(2, { id: 'c1', label: 'Looked up your tasks', status: 'done' }, false))
    await send(action(3, { id: 'c2', label: 'Archived 2 tasks', status: 'failed' }))
    expect(rows()).toEqual(['DoneLooked up your tasks', "Didn't workArchived 2 tasks"])
  })

  it('shows a request that could not be carried out as an error that says why, and the status line says so too', async () => {
    await open()
    await send(action(1, { id: 'error-1', label: 'Voice Mode needs a local reasoning model for this. Choose one in Models.', status: 'failed' }))
    await send(phase(2, 'error'))

    const error = container.querySelector('.vm-feed-list .vm-activity--error')
    expect(error?.getAttribute('role')).toBe('alert')
    expect(error?.querySelector('.vm-activity-label')?.textContent).toBe('Voice Mode needs a local reasoning model for this. Choose one in Models.')
    expect(pill()).toBe('Something went wrong')
    expect(container.querySelector('.vm-pill--failed')).not.toBeNull()
  })

  it('shows a task that finished on its own as a notice', async () => {
    await open()
    await send(action(1, { id: 'background-1', label: 'Quarterly report finished', status: 'done' }))
    await send(action(2, { id: 'background-2', label: "Standing desks didn't complete", status: 'failed' }))

    expect(rows()).toEqual(['FinishedQuarterly report finished', "Didn't finishStanding desks didn't complete"])
  })
})

describe('a task Basil started', () => {
  const task = (revision: number, status: string, created = true) =>
    action(revision, { id: 'c1', label: 'Started an agent: Summarize the notes', status: 'done', task_id: 'task-7', task_status: status }, created)
  const step = (content: string, id: string): VoiceBusEvent => ({
    event_type: 'agent_progress_update',
    agent_task_id: 'task-7',
    timeline_entry: { id, type: 'step', content, summary: content, detail_kind: 'step_note' },
  })

  it('reads its state the way every other window does and follows its progress', async () => {
    await open()
    await send(task(1, 'processing'))
    const card = () => container.querySelector('.vm-feed-list .conversation-task-card')!
    const detail = () => card().querySelector('.conversation-task-card__detail')?.textContent
    expect(card().querySelector('.conversation-task-card__label')?.textContent).toBe('Started an agent: Summarize the notes')
    expect(card().closest('.conversation-message--assistant')).not.toBeNull()
    expect(detail()).toBe('Working')
    expect(card().querySelector('.conversation-task-card__icon--live')).not.toBeNull()

    await send(step('Reading the notes', 's1'))
    await send(step('Writing the summary', 's2'))
    expect([...card().querySelectorAll('.conversation-task-card__steps li')].map((item) => item.textContent)).toEqual(['Reading the notes', 'Writing the summary'])

    await send(task(2, 'awaiting_user_input', false))
    expect(detail()).toBe('Needs attention')
    expect(card().getAttribute('role')).toBe('alert')
    expect(card().className).toContain('conversation-task-card--attention')

    await send(task(3, 'completed', false))
    expect(detail()).toBe('Completed')
    expect(card().querySelector('.conversation-task-card__icon--live')).toBeNull()
    expect(card().querySelector('.conversation-task-card__glyph')?.textContent).toBe('\u2713')

    await send(task(4, 'failed', false))
    expect(detail()).toBe("Couldn't complete")
    expect(card().className).toContain('conversation-task-card--failed')
  })

  it('ignores progress that is not readable, and progress for a task nobody started', async () => {
    await open()
    await send(task(1, 'processing'))
    await send({ event_type: 'agent_task_step_detail', agent_task_id: 'task-7', timeline_entry: { type: 'step', content: '{"action": "x"}', metadata: { raw_detail: true } } })
    await send({ event_type: 'agent_progress_update', agent_task_id: 'task-99', timeline_entry: { id: 'x', type: 'step', content: 'Somebody else', detail_kind: 'step_note' } })

    expect(container.querySelectorAll('.conversation-task-card__steps')).toHaveLength(0)
  })

  it('opens the task through the backend and reports a failure to open it', async () => {
    await open()
    await send(task(1, 'processing'))
    const button = [...container.querySelectorAll<HTMLButtonElement>('.conversation-task-card button')].find((candidate) => candidate.textContent === 'Open task')!

    await act(async () => { button.click() })
    expect(api.openTask).toHaveBeenCalledWith('task-7')

    ;(api.openTask as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('The Basil app is not connected.'))
    await act(async () => { button.click() })
    expect(container.querySelector('.vm-error')?.textContent).toBe('The Basil app is not connected.')
  })
})

describe('what Basil is waiting on', () => {
  it('shows the question and the approvals above the feed, and takes them away when answered', async () => {
    await open()
    await send({ event_type: 'voice_mode_question', revision: 1, question: 'Stop the invoice export?' })
    await send({ event_type: 'voice_mode_approval', revision: 2, resolved: false, approval: { approval_id: 'ap-1', summary: 'rm -rf build', reason: 'Cleaning up the build folder', by_voice: false } })

    const callouts = container.querySelector('.vm-callouts')!
    expect(callouts.querySelector('.vm-callout--question')?.textContent).toContain('Stop the invoice export?')
    expect(callouts.querySelector('.vm-callout--question')?.textContent).toContain('Say yes or no.')
    expect(callouts.querySelector('.vm-callout--approval')?.textContent).toContain('Decide this on the approval card.')
    expect(callouts.querySelector('.vm-callout--approval button')).toBeNull()

    await send({ event_type: 'voice_mode_approval', revision: 3, resolved: false, approval: { approval_id: 'ap-1', summary: 'rm -rf build', reason: '', by_voice: true } })
    expect(callouts.querySelector('.vm-callout--approval')?.textContent).toContain('Say "approve" or "deny", or decide on the approval card.')

    await send({ event_type: 'voice_mode_question', revision: 4, question: null })
    await send({ event_type: 'voice_mode_approval', revision: 5, resolved: true, approval: { approval_id: 'ap-1', summary: 'rm -rf build', reason: '', by_voice: true } })
    const region = container.querySelector('.vm-callouts')
    expect(region === null || region.getAttribute('aria-hidden') === 'true').toBe(true)
  })
})

describe('keeping in step with the backend', () => {
  it('drops an event that is already included in what it read, and applies the next one', async () => {
    apiState.live = liveFixture({ revision: 5, phase: 'idle' })
    await open()

    await send(phase(5, 'hearing'))
    expect(pill()).toBe('Listening for "Hey Basil"')
    await send(phase(6, 'hearing'))
    expect(pill()).toBe('Hearing you')
  })

  it('reads the state again after a missed revision, and keeps the events that arrived meanwhile', async () => {
    apiState.live = liveFixture({ revision: 5, phase: 'idle' })
    await open()
    const reads = api.getLive as ReturnType<typeof vi.fn>

    apiState.live = liveFixture({ revision: 8, phase: 'thinking', transcript: [{ id: 'line-1', role: 'user', text: 'What did I do yesterday', at: 6 }] })
    await send(phase(8, 'thinking'))

    expect(reads).toHaveBeenCalledTimes(2)
    expect(pill()).toBe('Thinking…')
    expect(rows()).toContain('YouWhat did I do yesterday')
    await send(phase(9, 'speaking'))
    expect(pill()).toBe('Speaking')
  })

  it('reads the state again when the connection drops and comes back, and ignores events that arrived while it was unsure', async () => {
    apiState.live = liveFixture({ revision: 5 })
    await open()
    const reads = api.getLive as ReturnType<typeof vi.fn>

    await act(async () => { socket.close() })
    expect(reads).toHaveBeenCalledTimes(2)
    apiState.live = liveFixture({ revision: 7, phase: 'speaking' })
    await act(async () => { socket.open() })

    expect(reads).toHaveBeenCalledTimes(3)
    expect(pill()).toBe('Speaking')
  })

  it('keeps the conversation on screen when the session ends, with a strip that offers to start again', async () => {
    await open()
    await send(line(1, 'line-1', 'user', 'Hello'))
    await send({ event_type: 'voice_mode_session_ended', revision: 2, reason: 'stopped' })
    await act(async () => { bridge.stateHandler!(INITIAL_HOST_STATE) })

    expect(rows()).toEqual(['YouHello'])
    expect(container.querySelector('.vm-empty')).toBeNull()
    const strip = container.querySelector('.vm-stopped-strip')!
    expect(strip.textContent).toContain('Voice Mode stopped')
    await act(async () => { strip.querySelector('button')!.click() })
    expect(bridge.sendHostCommand).toHaveBeenCalledWith({ type: 'start' })
  })

  it('keeps the stopped conversation when the backend, which has forgotten it, is read again', async () => {
    await open()
    await send(line(1, 'line-1', 'user', 'Hello'))
    await send({ event_type: 'voice_mode_session_ended', revision: 2, reason: 'stopped' })
    apiState.live = liveFixture({ revision: 2, active: false })

    await act(async () => { socket.close() })
    await act(async () => { socket.open() })

    expect(rows()).toEqual(['YouHello'])
    expect(container.querySelector('.vm-stopped-strip')).not.toBeNull()
  })

  it('clears the stopped conversation when a new session begins', async () => {
    await open()
    await send(line(1, 'line-1', 'user', 'Hello'))
    await send({ event_type: 'voice_mode_session_ended', revision: 2, reason: 'stopped' })
    await send(phase(3, 'hearing'))

    expect(rows()).toEqual(['You…'])
    expect(container.querySelector('.vm-stopped-strip')).toBeNull()
  })

  it('clears the stopped conversation when the window is closed, and never a running one', async () => {
    await open()
    await send(line(1, 'line-1', 'user', 'Hello'))
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Close window"]')!.click() })
    expect(rows()).toEqual(['YouHello'])

    await send({ event_type: 'voice_mode_session_ended', revision: 2, reason: 'stopped' })
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Close window"]')!.click() })
    expect(rows()).toEqual([])
    expect(container.querySelector('.vm-stopped-strip')).toBeNull()
  })

  it('draws a task scored partial as a partial result and not as a failure', async () => {
    await open()
    await send(action(1, { id: 'c1', label: 'Started an agent: Summarize the notes', status: 'done', task_id: 'task-7', task_status: 'failed', task_outcome: 'partial' }))
    const card = container.querySelector('.conversation-task-card')!
    expect(card.textContent).toContain('Partial result')
    expect(card.textContent).not.toContain("Couldn't complete")
  })

  it('keeps showing what it last had when the live state cannot be read', async () => {
    apiState.live = liveFixture({ revision: 3, transcript: [{ id: 'line-1', role: 'user', text: 'Hello there', at: 1 }] })
    await open()
    ;(api.getLive as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'))

    await act(async () => { socket.close() })
    await act(async () => { socket.open() })

    expect(rows()).toEqual(['YouHello there'])
  })
})

describe('following the newest row', () => {
  class FakeResizeObserver {
    observe() {}
    disconnect() {}
  }

  it('counts rows that arrive while the reader is looking at older ones, and jumps to them from the pill', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    try {
      await open()
      const scroller = container.querySelector<HTMLElement>('.vm-feed-scroll')!
      Object.defineProperty(scroller, 'scrollHeight', { value: 1000, configurable: true })
      Object.defineProperty(scroller, 'clientHeight', { value: 200, configurable: true })
      const scrollTo = (top: number) => act(async () => {
        scroller.scrollTop = top
        scroller.dispatchEvent(new Event('scroll'))
      })

      await scrollTo(800)
      await scrollTo(300)
      await send(line(1, 'line-1', 'user', 'First'))
      await send(line(2, 'line-2', 'assistant', 'Second'))

      const pillButton = container.querySelector<HTMLButtonElement>('.basil-new-items-pill')
      expect(pillButton?.textContent).toContain('2 new')
      await act(async () => { pillButton!.click() })

      expect(scroller.scrollTop).toBe(1000)
      expect(container.querySelector('.basil-new-items-pill')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
