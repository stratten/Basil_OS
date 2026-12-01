// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import App from './App'
import { FakeSocket } from './app/fakeSocket'
import { statusFixture } from './app/testFixtures'
import { INACTIVE_LIVE_SESSION, INITIAL_HOST_STATE, type HostCommand, type HostState, type InitMessage, type LiveSession, type ReasoningModelOption, type VoiceModeStatus } from './types'
import type { VoiceModeApi } from './services/voiceModeApi'
import { wsManager } from './services/voiceWebSocket'

const bridge = vi.hoisted(() => ({
  initHandler: undefined as ((config: InitMessage) => void) | undefined,
  stateHandler: undefined as ((state: HostState) => void) | undefined,
  dismissPanel: vi.fn(),
  minimizePanel: vi.fn(),
  collapsePanel: vi.fn(),
  expandPanel: vi.fn(),
  sendHostCommand: vi.fn<(command: HostCommand) => void>(),
}))

const MODEL_LIST: ReasoningModelOption[] = [
  { id: 'qwen3-8b', name: 'qwen3-8b', display_name: 'Qwen3 8B', category: 'local' },
  { id: 'claude-sonnet-5-5', name: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5 (Anthropic)', category: 'api' },
]

const apiState = vi.hoisted(() => ({
  api: undefined as VoiceModeApi | undefined,
  live: undefined as LiveSession | undefined,
  models: undefined as ReasoningModelOption[] | undefined,
  modelsError: undefined as Error | undefined,
}))

vi.mock('./services/bridge', () => ({
  registerInitHandler: (handler: (config: InitMessage) => void) => { bridge.initHandler = handler },
  registerThemeHandler: () => undefined,
  registerStateHandler: (handler: (state: HostState) => void) => { bridge.stateHandler = handler },
  notifyRendererReady: vi.fn(),
  dismissPanel: bridge.dismissPanel,
  minimizePanel: bridge.minimizePanel,
  collapsePanel: bridge.collapsePanel,
  expandPanel: bridge.expandPanel,
  sendHostCommand: bridge.sendHostCommand,
}))

vi.mock('./services/voiceModeApi', () => ({
  createVoiceModeApi: () => apiState.api,
}))

vi.mock('@shared/bubble/AnimatedBubble', async () => {
  const { createElement } = await import('react')
  return { default: (props: { mode: string; audioLevel?: number }) => createElement('div', { 'data-testid': 'orb', 'data-mode': props.mode, 'data-level': String(props.audioLevel ?? 0) }) }
})

vi.mock('./services/voiceWebSocket', async () => {
  const { FakeSocket: Socket } = await import('./app/fakeSocket')
  return { wsManager: new Socket() }
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const config: InitMessage = {
  theme: {
    backgroundPrimary: '#ffffff',
    backgroundSecondary: '#f5f5f7',
    primary: '#0a84ff',
    textPrimary: '#000000',
    textSecondary: '#333333',
  },
  fonts: { fontFamily: 'Arial', fontFamilyMedium: 'Arial', fontFamilyBold: 'Arial' },
  apiBaseUrl: 'http://127.0.0.1:9000',
  wsUrl: 'ws://127.0.0.1:9000/ws',
  state: INITIAL_HOST_STATE,
}

function fakeApi(status: VoiceModeStatus | Error): VoiceModeApi {
  return {
    getStatus: vi.fn(async () => { if (status instanceof Error) throw status; return status }),
    getLive: vi.fn(async () => apiState.live ?? INACTIVE_LIVE_SESSION),
    openTask: vi.fn(async () => undefined),
    getReasoningModels: vi.fn(async () => { if (apiState.modelsError) throw apiState.modelsError; return apiState.models ?? MODEL_LIST }),
    updateSettings: vi.fn(async () => statusFixture().settings),
    installPack: vi.fn(async () => statusFixture().pack),
    removePack: vi.fn(async () => statusFixture().pack),
    deleteVoiceprint: vi.fn(async () => undefined),
    readShadowLog: vi.fn(async () => [{ ts: '2026-11-27T09:07:58Z', text: 'hello there', addressed: false, action: 'ignore' }]),
    deleteShadowLog: vi.fn(async () => undefined),
    previewVoice: vi.fn(async () => new Blob()),
  }
}

let container: HTMLElement
let root: Root
const socket = wsManager as unknown as FakeSocket

async function open(status: VoiceModeStatus | Error, host: HostState = INITIAL_HOST_STATE) {
  apiState.api = fakeApi(status)
  await act(async () => { root.render(<App />) })
  await act(async () => { bridge.initHandler!({ ...config, state: host }) })
  return apiState.api
}

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>('button')].find((candidate) => candidate.textContent?.trim() === label)
  if (!found) throw new Error(`No button named ${label}`)
  return found
}

function picker(label: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (!found) throw new Error(`No picker named ${label}`)
  return found
}

function shown(label: string): string | null | undefined {
  return picker(label).querySelector('span')?.textContent
}

async function openSettings() {
  await act(async () => { button('Settings').click() })
}

async function choose(label: string, optionName: string) {
  await act(async () => { picker(label).click() })
  const option = [...document.body.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].find((candidate) => candidate.textContent === optionName)
  if (!option) throw new Error(`No option ${optionName} in ${label}`)
  await act(async () => { option.click() })
}

beforeEach(() => {
  apiState.live = undefined
  apiState.models = undefined
  apiState.modelsError = undefined
  bridge.dismissPanel.mockClear()
  bridge.minimizePanel.mockClear()
  bridge.collapsePanel.mockClear()
  bridge.expandPanel.mockClear()
  bridge.sendHostCommand.mockClear()
  socket.reset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe('VoiceModePanel App', () => {
  it('shows only a placeholder until the host sends its init message', async () => {
    apiState.api = fakeApi(statusFixture())
    await act(async () => { root.render(<App />) })

    expect(container.textContent).toBe('')
  })

  it('offers only the download until the pack is installed', async () => {
    const api = await open(statusFixture({ pack: { state: 'not_installed', progress: 0, bytes_done: 0, bytes_total: 357826372, error: null } }))

    expect(container.textContent).toContain('Voice Mode is optional')
    expect(container.textContent).not.toContain('Your voiceprint')

    await act(async () => { button('Download Voice Mode').click() })
    expect(api.installPack).toHaveBeenCalledTimes(1)
  })

  it('shows the shared download progress while installing', async () => {
    await open(statusFixture({ pack: { state: 'installing', progress: 0.5, bytes_done: 178913186, bytes_total: 357826372, error: null } }))

    const bar = container.querySelector('[role="progressbar"]')
    expect(bar?.getAttribute('aria-valuenow')).toBe('50')
    expect(container.textContent).toContain('179 MB / 358 MB')
  })

  it('keeps every setting in a drawer that starts closed and opens from the footer', async () => {
    await open(statusFixture())
    const drawer = () => document.getElementById('vm-settings-drawer')!

    for (const title of ['Download', 'Listening', 'Voice and announcements', 'Models', 'Your voiceprint', 'Listening log']) {
      expect([...drawer().querySelectorAll('h2')].map((heading) => heading.textContent)).toContain(title)
    }
    expect(container.querySelector('.vm-pill')?.textContent).toBe('Voice Mode is off')
    expect(button('Settings').getAttribute('aria-expanded')).toBe('false')
    expect(drawer().getAttribute('aria-hidden')).toBe('true')

    await openSettings()
    expect(button('Hide Settings').getAttribute('aria-expanded')).toBe('true')
    expect(drawer().getAttribute('aria-hidden')).toBeNull()
  })

  it('has no Start control or microphone meter inside the settings, and no retired cards', async () => {
    await open(statusFixture())

    expect(document.getElementById('vm-settings-drawer')!.textContent).not.toContain('Start Voice Mode')
    expect(container.querySelector('[role="meter"]')).toBeNull()
    expect([...container.querySelectorAll('h2')].map((heading) => heading.textContent)).not.toContain('Conversation')
  })

  it('sends start from the footer, then stop once the host reports it is listening', async () => {
    await open(statusFixture())
    await act(async () => { button('Start Voice Mode').click() })
    expect(bridge.sendHostCommand).toHaveBeenCalledWith({ type: 'start' })

    await act(async () => { bridge.stateHandler!({ ...INITIAL_HOST_STATE, phase: 'listening' }) })
    expect(container.querySelector('.vm-pill')?.textContent).toBe('Listening for "Hey Basil"')

    await act(async () => { button('Stop Voice Mode').click() })
    expect(bridge.sendHostCommand).toHaveBeenCalledWith({ type: 'stop' })
  })

  it('disables ambient mode and says why when it is blocked', async () => {
    await open(statusFixture({ capabilities: { local_asr: true, local_reasoning: false, ambient_allowed: false, ambient_blockers: ['pack_missing'] } }))

    const ambient = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((radio) => radio.textContent?.includes('Ambient'))!
    expect(ambient.disabled).toBe(true)
    expect(container.textContent).toContain('Ambient is unavailable: Download Voice Mode first.')
  })

  it('warns but does not block ambient mode when no voiceprint is set up', async () => {
    const base = statusFixture({ enrolled: false })
    await open(statusFixture({ enrolled: false, settings: { ...base.settings, entry_mode: 'ambient' } }))

    const ambient = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((radio) => radio.textContent?.includes('Ambient'))!
    expect(ambient.disabled).toBe(false)
    expect(button('Start Voice Mode').disabled).toBe(false)
    expect(container.textContent).toContain("No voiceprint is set up, so Basil can't tell your voice from anyone else's.")
    expect(container.textContent).not.toContain('Ambient is unavailable')
  })

  it('shows no voiceprint warning in wake word mode without a voiceprint', async () => {
    await open(statusFixture({ enrolled: false }))
    expect(container.textContent).not.toContain("can't tell your voice from anyone else's")
  })

  it('shows no voiceprint warning in ambient mode once a voiceprint exists', async () => {
    const base = statusFixture({ enrolled: true })
    await open(statusFixture({ enrolled: true, settings: { ...base.settings, entry_mode: 'ambient' } }))
    expect(container.textContent).not.toContain("can't tell your voice from anyone else's")
  })

  it('keeps Start enabled with a cloud transcription model and explains why Ambient is unavailable', async () => {
    await open(statusFixture({ capabilities: { local_asr: false, local_reasoning: true, ambient_allowed: false, ambient_blockers: ['asr_unavailable'] } }))

    expect(button('Start Voice Mode').disabled).toBe(false)
    const ambient = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((radio) => radio.textContent?.includes('Ambient'))!
    expect(ambient.disabled).toBe(true)
    expect(container.textContent).toContain('Ambient transcribes everything you say, so it needs a local transcription model.')
  })

  it('disables Start when Ambient is the saved mode but is blocked, and points to Wake word', async () => {
    const base = statusFixture()
    await open(statusFixture({
      settings: { ...base.settings, entry_mode: 'ambient' },
      capabilities: { local_asr: false, local_reasoning: true, ambient_allowed: false, ambient_blockers: ['asr_unavailable'] },
    }))

    expect(button('Start Voice Mode').disabled).toBe(true)
    expect(container.textContent).toContain('Choose Wake word to start Voice Mode.')
  })

  it('changes the entry mode through the backend', async () => {
    const api = await open(statusFixture())
    const ambient = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((radio) => radio.textContent?.includes('Ambient'))!

    await act(async () => { ambient.click() })

    expect(api.updateSettings).toHaveBeenCalledWith({ entry_mode: 'ambient' })
  })

  it('asks the host to change the output route', async () => {
    await open(statusFixture())

    await act(async () => { button('Headphones').click() })

    expect(bridge.sendHostCommand).toHaveBeenCalledWith({ type: 'setRouteOverride', value: 'headphones' })
  })

  it('asks before deleting the listening log, and shows entries on request', async () => {
    const api = await open(statusFixture())

    await act(async () => { button('Show Recent Entries').click() })
    expect(container.textContent).toContain('hello there')

    await act(async () => { button('Delete Log').click() })
    expect(api.deleteShadowLog).not.toHaveBeenCalled()
    await act(async () => { button('Delete').click() })
    expect(api.deleteShadowLog).toHaveBeenCalledTimes(1)
    expect(container.textContent).not.toContain('hello there')
  })

  it('shows an error and a retry when the backend cannot be reached', async () => {
    const api = await open(new Error('Basil is not available yet.'))

    expect(container.textContent).toContain('Voice Mode is unavailable')
    expect(container.textContent).toContain('Basil is not available yet.')
    await act(async () => { button('Try Again').click() })
    expect((api.getStatus as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1)
  })

  it('shows the voiceprint setup progress and cancels through the host', async () => {
    await open(statusFixture(), {
      ...INITIAL_HOST_STATE,
      phase: 'enrolling',
      enrollment: { seconds: 10, targetSeconds: 20, prompt: 'The quick brown fox.' },
    })

    expect(container.textContent).toContain('Read aloud: The quick brown fox.')
    await act(async () => { button('Cancel Voiceprint Setup').click() })
    expect(bridge.sendHostCommand).toHaveBeenCalledWith({ type: 'stop' })
  })

  it('closes from the title bar and has no Done button, because the X does the same job', async () => {
    await open(statusFixture())

    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Close window"]')!.click() })

    expect(bridge.dismissPanel).toHaveBeenCalledTimes(1)
    expect([...container.querySelectorAll('button')].some((candidate) => candidate.textContent?.trim() === 'Done')).toBe(false)
  })

  it('draws the footer buttons with the shared circle icons', async () => {
    await open(statusFixture())
    const footer = container.querySelector('.vm-footer')!
    expect([...footer.querySelectorAll('button')].map((candidate) => candidate.textContent?.trim())).toEqual(['Settings', 'Start Voice Mode'])
    expect(footer.querySelectorAll('button svg circle[r="5.7"]')).toHaveLength(2)

    await act(async () => { bridge.stateHandler!({ ...INITIAL_HOST_STATE, phase: 'listening' }) })
    expect([...footer.querySelectorAll('button')].map((candidate) => candidate.textContent?.trim())).toEqual(['Settings', 'Mute', 'Stop Voice Mode'])
    expect(footer.querySelectorAll('button svg circle[r="5.7"]')).toHaveLength(3)
  })

  it('mutes and unmutes without stopping, and says it is muted', async () => {
    await open(statusFixture(), { ...INITIAL_HOST_STATE, phase: 'listening' })
    await act(async () => { button('Mute').click() })
    expect(bridge.sendHostCommand).toHaveBeenCalledWith({ type: 'mute' })
    expect(bridge.sendHostCommand).not.toHaveBeenCalledWith({ type: 'stop' })

    await act(async () => { bridge.stateHandler!({ ...INITIAL_HOST_STATE, phase: 'suspended', muted: true, phaseDetail: 'Muted' }) })
    expect(container.querySelector('.vm-pill')?.textContent).toBe('Muted')
    expect(container.textContent).toContain('released the microphone')
    expect(button('Stop Voice Mode')).toBeTruthy()
    await act(async () => { button('Unmute').click() })
    expect(bridge.sendHostCommand).toHaveBeenCalledWith({ type: 'unmute' })
  })

  it('offers no Mute while a meeting has paused Voice Mode or a voiceprint is being set up', async () => {
    await open(statusFixture(), { ...INITIAL_HOST_STATE, phase: 'suspended', muted: false, phaseDetail: 'Paused during a meeting' })
    expect([...container.querySelectorAll('.vm-footer button')].map((candidate) => candidate.textContent?.trim())).not.toContain('Mute')
    expect(container.querySelector('.vm-pill')?.textContent).toBe('Paused during a meeting')
    await act(async () => { bridge.stateHandler!({ ...INITIAL_HOST_STATE, phase: 'enrolling' }) })
    expect([...container.querySelectorAll('.vm-footer button')].map((candidate) => candidate.textContent?.trim())).not.toContain('Mute')
  })

  it('offers the same close, minimize, and collapse controls as the other Basil windows', async () => {
    await open(statusFixture())
    const controls = [...container.querySelectorAll<HTMLButtonElement>('.basil-window-controls button')].map((control) => control.getAttribute('aria-label'))

    expect(controls).toEqual(['Close window', 'Minimize window', 'Collapse window'])
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Minimize window"]')!.click() })
    expect(bridge.minimizePanel).toHaveBeenCalledTimes(1)

    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Collapse window"]')!.click() })
    expect(bridge.collapsePanel).toHaveBeenCalledTimes(1)
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Expand window"]')!.click() })
    expect(bridge.expandPanel).toHaveBeenCalledTimes(1)
  })
})

describe('VoiceModePanel settings', () => {
  it('turns spoken approvals on through the backend when a voiceprint exists', async () => {
    const api = await open(statusFixture())
    await openSettings()

    await act(async () => { container.querySelector<HTMLInputElement | HTMLButtonElement>('#vm-spoken-approvals')!.click() })

    expect(api.updateSettings).toHaveBeenCalledWith({ spoken_approvals: true })
    expect(container.textContent).toContain('Approving needs your voiceprint to match and works once, never as a standing permission.')
  })

  it('keeps spoken approvals off and says why when no voiceprint is set up', async () => {
    await open(statusFixture({ enrolled: false }))

    expect(container.querySelector<HTMLInputElement | HTMLButtonElement>('#vm-spoken-approvals')!.disabled).toBe(true)
    expect(container.textContent).toContain('Set up your voiceprint first.')
  })

  it('has no switch for letting Basil work on what you ask, because the orchestrator is the only way Voice Mode acts', async () => {
    await open(statusFixture())

    expect(container.querySelector('#vm-orchestrator')).toBeNull()
    expect(container.textContent).not.toContain('Let Basil work on what you ask')
    expect(container.textContent).not.toContain('Understanding')
  })

  it('shows two model roles and a selector for both', async () => {
    await open(statusFixture())

    expect([...container.querySelectorAll('h2')].map((heading) => heading.textContent)).toContain('Models')
    expect(['Model for both', 'Model for listening check', 'Model for orchestrator'].map((label) => shown(label))).toEqual(['Automatic', 'Automatic', 'Automatic'])
    expect(container.querySelector('button[aria-label="Model for understanding"]')).toBeNull()
    expect(container.textContent).not.toContain('is sent to')
  })

  it('offers every model, local or provider, in each role and saves the choice for just that role', async () => {
    const api = await open(statusFixture())

    await act(async () => { picker('Model for orchestrator').click() })
    const labels = [...document.body.querySelectorAll('[role="listbox"] [role="option"]')].map((option) => option.textContent)
    expect(labels).toEqual(['Automatic', 'Qwen3 8B', 'Claude Sonnet 5.5 (Anthropic)'])
    expect([...document.body.querySelectorAll('[role="listbox"] [role="group"]')].map((group) => group.getAttribute('aria-label'))).toEqual(['Local Models', 'API Models'])
    await act(async () => { [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((option) => option.textContent === 'Qwen3 8B')!.click() })

    expect(api.updateSettings).toHaveBeenCalledTimes(1)
    expect(api.updateSettings).toHaveBeenCalledWith({ orchestrator_model: 'qwen3-8b' })
  })

  it('clears a role back to Automatic from the same menu', async () => {
    const api = await open(statusFixture({ settings: { ...statusFixture().settings, orchestrator_model: 'qwen3-8b' } }))

    await choose('Model for orchestrator', 'Automatic')

    expect(api.updateSettings).toHaveBeenCalledWith({ orchestrator_model: '' })
  })

  it('sets both roles at once from the single selector', async () => {
    const api = await open(statusFixture())

    await choose('Model for both', 'Qwen3 8B')

    expect(api.updateSettings).toHaveBeenCalledWith({ listening_model: 'qwen3-8b', orchestrator_model: 'qwen3-8b' })
  })

  it('shows the shared choice on the single selector and says when the roles differ', async () => {
    await open(statusFixture({ settings: { ...statusFixture().settings, listening_model: 'qwen3-8b', orchestrator_model: 'qwen3-8b' } }))
    expect(shown('Model for both')).toBe('Qwen3 8B')
    act(() => { root.unmount() })
    root = createRoot(container)

    await open(statusFixture({ settings: { ...statusFixture().settings, listening_model: 'qwen3-8b', orchestrator_model: 'claude-sonnet-5-5' } }))
    expect(shown('Model for both')).toBe('Different for each')
  })

  it('says what goes to a provider only for the roles that use one', async () => {
    await open(statusFixture({ settings: { ...statusFixture().settings, listening_model: 'qwen3-8b', orchestrator_model: 'claude-sonnet-5-5' } }))

    expect(container.textContent).toContain('What you ask, your profile, your recent tasks and anything Basil looks up for you are sent to Claude Sonnet 5.5 (Anthropic)')
    expect(container.textContent).not.toContain('Everything Basil hears while listening')
  })

  it('warns that listening on a provider sends everything it hears', async () => {
    await open(statusFixture({ settings: { ...statusFixture().settings, listening_model: 'claude-sonnet-5-5' } }))

    expect(container.textContent).toContain('Everything Basil hears while listening, including conversations that are not meant for it, is sent to Claude Sonnet 5.5 (Anthropic).')
  })

  it('keeps a chosen model that is no longer available visible and says Basil is using Automatic', async () => {
    await open(statusFixture({ settings: { ...statusFixture().settings, orchestrator_model: 'retired-model' } }))

    expect(shown('Model for orchestrator')).toBe('retired-model (not available)')
    expect(container.textContent).toContain('This model is not available right now, so Basil is using Automatic for this part instead.')
  })

  it('says so and leaves the choices unchanged when the model list cannot be read', async () => {
    apiState.modelsError = new Error('registry unavailable')
    await open(statusFixture())

    expect(container.textContent).toContain('Basil could not list the reasoning models, so these choices cannot be changed right now.')
    expect(picker('Model for orchestrator').disabled).toBe(true)
    expect(shown('Model for orchestrator')).toBe('No models available')
  })

  it('does not call a chosen model unavailable when the list could not be read', async () => {
    apiState.modelsError = new Error('registry unavailable')
    await open(statusFixture({ settings: { ...statusFixture().settings, orchestrator_model: 'qwen3-8b' } }))

    expect(container.textContent).not.toContain('This model is not available right now')
  })
})

describe('VoiceModePanel connection to the backend', () => {
  it('connects to the shared event bus the host named, and disconnects when the window goes away', async () => {
    await open(statusFixture())
    expect(socket.connect).toHaveBeenCalledWith('ws://127.0.0.1:9000/ws')

    act(() => { root.unmount() })
    expect(socket.disconnect).toHaveBeenCalledTimes(1)
    root = createRoot(container)
  })

  it('re-reads the status when the backend says it changed and when the connection returns, and never on a timer', async () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval')
    const api = await open(statusFixture())
    const reads = api.getStatus as ReturnType<typeof vi.fn>
    const before = reads.mock.calls.length

    await act(async () => { socket.emit({ event_type: 'voice_mode_status_changed' }) })
    expect(reads.mock.calls.length).toBe(before + 1)

    await act(async () => { socket.open() })
    expect(reads.mock.calls.length).toBe(before + 2)

    await act(async () => { socket.emit({ event_type: 'voice_mode_phase', revision: 1, phase: 'hearing' }) })
    expect(reads.mock.calls.length).toBe(before + 2)
    expect(setIntervalSpy).not.toHaveBeenCalled()
    setIntervalSpy.mockRestore()
  })

  it('reads the status at most twice for a burst of changes', async () => {
    const api = await open(statusFixture())
    const reads = api.getStatus as ReturnType<typeof vi.fn>
    const before = reads.mock.calls.length
    let release: () => void = () => undefined
    reads.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(statusFixture()) }))

    await act(async () => {
      for (let count = 0; count < 5; count += 1) socket.emit({ event_type: 'voice_mode_status_changed' })
    })
    expect(reads.mock.calls.length).toBe(before + 1)
    await act(async () => { release() })

    expect(reads.mock.calls.length).toBe(before + 2)
  })

  it('shows the shared offline notice when the backend connection drops', async () => {
    await open(statusFixture())
    expect(container.querySelector('.backend-liveness-banner')).toBeNull()

    await act(async () => { socket.setLiveness('disconnected') })

    expect(container.querySelector('.backend-liveness-banner')?.getAttribute('data-liveness')).toBe('disconnected')
  })
})
