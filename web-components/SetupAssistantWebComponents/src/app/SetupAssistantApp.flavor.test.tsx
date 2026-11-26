// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { SetupAssistantApp } from './SetupAssistantApp'

const harness = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  version: 0,
  setGuidedProfile: vi.fn(),
  saveBasics: vi.fn(),
  offered: null as unknown,
  state: {
    setupStage: 'welcome',
    setupAgentModelAccess: null,
    observations: [],
    messages: [],
    activeArtifact: undefined,
    artifacts: [],
    pendingProposals: {},
    currentChips: [],
    isStreaming: false,
    importedContext: null,
    guidedProfile: null,
    discoveryFacts: [],
    wasSkipped: false,
    isFinalizingWrapUp: false,
    finalizeError: null,
    latestProgressNarration: null,
    lastStreamActivity: null,
    trackedAgentTasks: {},
    trackedAssistantSessions: {},
    sessionAgenda: [],
    pendingAgendaConfirmations: {},
    isAgendaSidebarCollapsed: false,
  } as any,
}))

vi.mock('@/state/setupAssistantStore', async () => {
  const { useSyncExternalStore } = await import('react')
  const store = {
    get state() { return harness.state },
    setStage: (stage: string) => {
      harness.state = { ...harness.state, setupStage: stage }
      harness.version += 1
      harness.listeners.forEach(listener => listener())
    },
    setInteractionStyle: vi.fn(),
    setGuidedProfile: harness.setGuidedProfile,
    appendUserMessage: vi.fn(),
    setModelAccess: vi.fn(),
    setExpressComfort: vi.fn(),
    setAgendaSidebarCollapsed: vi.fn(),
    applyEvent: vi.fn(),
    mergeImportedContext: vi.fn(),
    clearImportedProfile: vi.fn(),
  }
  return {
    useSetupAssistantStore: () => {
      useSyncExternalStore(
        listener => {
          harness.listeners.add(listener)
          return () => harness.listeners.delete(listener)
        },
        () => harness.version,
      )
      return store
    },
  }
})

vi.mock('./hooks/useSetupAgentStream', () => ({
  useSetupAgentStream: () => ({
    startStream: vi.fn(),
    abort: vi.fn(),
    buildRequest: vi.fn(),
    isOrientationAgentSettled: false,
    resetOrientationSettled: vi.fn(),
  }),
}))
vi.mock('./hooks/useSetupObservations', () => ({ useSetupObservations: () => ({ handleAgendaConfirmationResolved: vi.fn() }) }))
vi.mock('./hooks/useSetupDiscovery', () => ({
  useSetupDiscovery: () => ({
    fetchDiscoveryFactsForOrientation: vi.fn(),
    collectOptionalEmailMetadataIfUseful: vi.fn(),
    isDiscoveryFetching: false,
  }),
}))
vi.mock('./hooks/useSetupProposalActions', () => ({ useSetupProposalActions: () => ({ handleReceiptAction: vi.fn() }) }))
vi.mock('./hooks/useSetupCompletion', () => ({ useSetupCompletion: () => ({ handleFinish: vi.fn(), handleSkip: vi.fn() }) }))
vi.mock('./hooks/useSetupProgressSaver', () => ({ useSetupProgressSaver: () => {} }))
vi.mock('./hooks/useSavedSetupSession', () => ({
  useSavedSetupSession: () => ({ offeredSession: harness.offered, resume: vi.fn(), startOver: vi.fn() }),
}))
vi.mock('@/components/resume/ResumeChoice', () => ({ ResumeChoice: () => <div data-testid="resume" /> }))

vi.mock('@/services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/api')>()),
  saveGuidedProfileBasics: harness.saveBasics,
}))

vi.mock('@/components/guided/GuidedSetup', () => ({
  GuidedSetup: (props: {
    startAtLastQuestion: boolean
    onFinished: (answers: unknown) => void
    onSwitchStyle: () => void
  }) => (
    <div data-testid="guided" data-at-end={String(props.startAtLastQuestion)}>
      <button
        type="button"
        data-testid="guided-finish"
        onClick={() => props.onFinished({
          preferredName: 'Ada',
          roleId: 'engineer',
          otherRole: '',
          goalIds: ['email'],
          toolIds: ['email', 'calendar'],
          connectChoice: 'now',
        })}
      >
        Finish questions
      </button>
      <button type="button" data-testid="guided-switch" onClick={props.onSwitchStyle}>Switch</button>
    </div>
  ),
}))

vi.mock('@/components/intro/IntroAndPrivacy', () => ({
  IntroAndPrivacy: (props: { steps?: readonly string[]; stepNumbering?: unknown; onBackToStart?: () => void }) => (
    <div data-testid="intro" data-steps={JSON.stringify(props.steps)} data-numbering={JSON.stringify(props.stepNumbering ?? null)}>
      <button type="button" data-testid="intro-back" onClick={props.onBackToStart}>Back</button>
    </div>
  ),
}))

vi.mock('@/components/layout/SetupShell', () => ({ SetupShell: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock('@/components/transitions/StageTransition', () => ({ StageTransition: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock('@/services/bridge', () => ({
  closeSetupAssistant: vi.fn(),
  notifySetupAssistantReady: vi.fn(),
  isSetupNativeBridgeAvailable: vi.fn(() => false),
  resolveSetupHotkeys: vi.fn(),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const press = (id: string) => act(() => { byTestId(id)!.click() })
const radio = (title: string) => [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(option => option.textContent!.includes(title))!
const pressContinueOnChooser = () => act(() => { container.querySelector<HTMLButtonElement>('.welcome-intro-primary')!.click() })

beforeEach(() => {
  harness.setGuidedProfile.mockReset()
  harness.saveBasics.mockReset()
  harness.saveBasics.mockResolvedValue({ saved: true })
  harness.offered = null
  harness.state = { ...harness.state, setupStage: 'welcome' }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<SetupAssistantApp />) })
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe('SetupAssistantApp setup styles', () => {
  it('opens on the choice between the two styles', () => {
    expect(container.textContent).toContain('How would you like to get started?')
    expect(container.querySelector('.setup-path-list')).not.toBeNull()
    expect(byTestId('guided')).toBeNull()
  })

  it('takes the conversation-first style to the existing selector, with a way to try the other style', () => {
    act(() => { radio('Talk it through').click() })
    pressContinueOnChooser()

    expect(container.textContent).toContain("Choose how you'd like to set up.")
    act(() => { container.querySelector<HTMLButtonElement>('.flavor-switch-link')!.click() })

    expect(container.textContent).toContain('How would you like to get started?')
  })

  it('opens the shortened two-step intro without a continued count on the conversation-first style', () => {
    act(() => { radio('Talk it through').click() })
    pressContinueOnChooser()
    act(() => { radio('Set it up with me').click() })
    act(() => { container.querySelector<HTMLButtonElement>('.welcome-intro-primary')!.click() })

    expect(byTestId('intro')!.dataset.steps).toBe('["downloads","model"]')
    expect(byTestId('intro')!.dataset.numbering).toBe('null')
  })

  it('takes the guided style to the questions, and finishing hands the answers to the store and the profile', () => {
    act(() => { radio('Answer a few questions').click() })
    pressContinueOnChooser()
    expect(byTestId('guided')!.dataset.atEnd).toBe('false')

    press('guided-finish')

    expect(harness.setGuidedProfile).toHaveBeenCalledWith({
      preferred_name: 'Ada',
      role: 'Engineer or developer',
      goals: ['Write and answer email faster'],
      tools: ['Email', 'Calendar'],
      wants_connected: ['Email', 'Calendar'],
    })
    expect(harness.saveBasics).toHaveBeenCalledWith({ preferred_name: 'Ada', job_title: 'Engineer or developer' })
    expect(byTestId('intro')!.dataset.steps).toBe('["downloads","model"]')
    expect(JSON.parse(byTestId('intro')!.dataset.numbering!)).toEqual({ offset: 5, total: 7 })
  })

  it('goes back from the model screens to the last question rather than to the style choice', () => {
    act(() => { radio('Answer a few questions').click() })
    pressContinueOnChooser()
    press('guided-finish')

    press('intro-back')

    expect(byTestId('guided')!.dataset.atEnd).toBe('true')
  })

  it('still reaches the model screens when saving the name and role fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    harness.saveBasics.mockRejectedValue(new Error('offline'))
    act(() => { radio('Answer a few questions').click() })
    pressContinueOnChooser()

    await act(async () => { press('guided-finish') })

    expect(byTestId('intro')).not.toBeNull()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('shows the saved-session choice instead of the style choice when a session is waiting', () => {
    harness.offered = { savedAt: 'earlier' }
    act(() => { root.render(<SetupAssistantApp />) })

    expect(byTestId('resume')).not.toBeNull()
    expect(container.textContent).not.toContain('How would you like to get started?')
  })

  it('returns to the style choice from the questions', () => {
    act(() => { radio('Answer a few questions').click() })
    pressContinueOnChooser()

    press('guided-switch')

    expect(container.textContent).toContain('How would you like to get started?')
  })
})
