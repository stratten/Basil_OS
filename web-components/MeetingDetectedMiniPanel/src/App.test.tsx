// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import App, { headerLabel } from './App'
import type { InitMessage, MeetingInfo } from './types'

const state = vi.hoisted(() => ({
  initHandler: undefined as ((config: InitMessage) => void) | undefined,
  themeHandler: undefined as ((theme: InitMessage['theme'], fonts: InitMessage['fonts']) => void) | undefined,
  meetingsHandler: undefined as ((meetings: MeetingInfo[]) => void) | undefined,
  startMeeting: vi.fn(),
  dismissMeeting: vi.fn(),
  requestResize: vi.fn(),
}))

vi.mock('./services/bridge', () => ({
  registerInitHandler: (handler: (config: InitMessage) => void) => { state.initHandler = handler },
  registerThemeHandler: (handler: (theme: InitMessage['theme'], fonts: InitMessage['fonts']) => void) => { state.themeHandler = handler },
  registerMeetingsHandler: (handler: (meetings: MeetingInfo[]) => void) => { state.meetingsHandler = handler },
  notifyReady: vi.fn(),
  startMeeting: state.startMeeting,
  dismissMeeting: state.dismissMeeting,
  requestResize: state.requestResize,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

const config: InitMessage = {
  theme: {
    backgroundPrimary: '#ffffff',
    backgroundSecondary: '#f5f5f7',
    primary: '#0a84ff',
    secondary: '#6b7280',
    textPrimary: '#000000',
    textSecondary: '#333333',
  },
  fonts: { fontFamily: 'Arial', fontFamilyMedium: 'Arial', fontFamilyBold: 'Arial' },
}

function meeting(promptKey: string, overrides: Partial<MeetingInfo> = {}): MeetingInfo {
  return {
    promptKey,
    appName: 'Zoom',
    bundleID: 'us.zoom.xos',
    mode: 'prompt',
    displayTitle: 'Zoom',
    calendarTitle: '',
    calendarName: '',
    calendarAttendees: [],
    calendarJoinURL: '',
    calendarHasCallInfo: false,
    calendarEventID: '',
    canJoinMeeting: false,
    ...overrides,
  }
}

function show(meetings: MeetingInfo[]) {
  act(() => { state.meetingsHandler?.(meetings) })
}

function cards(): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.meeting-card'))
}

function buttonIn(card: HTMLElement, label: string): HTMLButtonElement {
  const button = Array.from(card.querySelectorAll('button')).find((candidate) => candidate.textContent === label)
  if (!button) throw new Error(`No "${label}" button in card`)
  return button
}

beforeEach(() => {
  state.startMeeting.mockClear()
  state.dismissMeeting.mockClear()
  state.requestResize.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<App />) })
  act(() => { state.initHandler?.(config) })
})

afterEach(() => {
  document.documentElement.style.removeProperty('--text-scale')
  act(() => { root.unmount() })
  container.remove()
})

describe('meeting detected panel', () => {
  it('shows a placeholder and no actions before any meeting arrives', () => {
    expect(cards()).toHaveLength(0)
    expect(container.textContent).toContain('Preparing meeting prompt...')
    expect(container.querySelectorAll('button')).toHaveLength(0)
  })

  it('shows one card with the single-meeting header', () => {
    show([meeting('audio:us.zoom.xos:1')])
    expect(cards()).toHaveLength(1)
    expect(container.querySelector('.mini-panel-header-title')?.textContent).toBe('Meeting/call detected')
  })

  it('stacks one card per overlapping meeting in the order received, and counts them in the header', () => {
    show([
      meeting('evt-a@1', { displayTitle: 'Design review', appName: 'Zoom' }),
      meeting('evt-b@1', { displayTitle: 'Standup', appName: 'Google Meet' }),
      meeting('audio:com.google.Chrome:2', { displayTitle: 'Chrome', appName: 'Chrome' }),
    ])
    expect(cards().map((card) => card.getAttribute('data-prompt-key'))).toEqual(['evt-a@1', 'evt-b@1', 'audio:com.google.Chrome:2'])
    expect(cards().map((card) => card.querySelector('.meeting-title')?.textContent)).toEqual(['Design review', 'Standup', 'Chrome'])
    expect(container.querySelector('.mini-panel-header-title')?.textContent).toBe('3 meetings/calls detected')
  })

  it('offers only Dismiss on a calendar meeting with no call link, and Join call on every other card', () => {
    show([
      meeting('evt-a@1', { displayTitle: 'In person', calendarEventID: 'evt-a@1', canJoinMeeting: false }),
      meeting('evt-b@1', { displayTitle: 'Linked', calendarEventID: 'evt-b@1', canJoinMeeting: true }),
      meeting('audio:us.zoom.xos:1'),
    ])
    const labels = cards().map((card) => Array.from(card.querySelectorAll('button')).map((button) => button.textContent))
    expect(labels).toEqual([['Dismiss'], ['Join call', 'Dismiss'], ['Join call', 'Dismiss']])
  })

  it('joins and dismisses the card that was clicked, not the others', () => {
    show([meeting('evt-a@1', { displayTitle: 'Design review' }), meeting('evt-b@1', { displayTitle: 'Standup' })])
    const [first, second] = cards()

    act(() => { buttonIn(second, 'Join call').click() })
    expect(state.startMeeting).toHaveBeenCalledExactlyOnceWith('evt-b@1')

    act(() => { buttonIn(first, 'Dismiss').click() })
    expect(state.dismissMeeting).toHaveBeenCalledExactlyOnceWith('evt-a@1')
  })

  it('removes a card when the host sends a shorter list, leaving the rest in place', () => {
    show([meeting('evt-a@1'), meeting('evt-b@1')])
    show([meeting('evt-b@1')])
    expect(cards().map((card) => card.getAttribute('data-prompt-key'))).toEqual(['evt-b@1'])
    expect(container.querySelector('.mini-panel-header-title')?.textContent).toBe('Meeting/call detected')
  })

  it('updates a card in place when the host resends its prompt with more detail', () => {
    show([meeting('evt-a@1', { displayTitle: 'Zoom' }), meeting('evt-b@1')])
    show([meeting('evt-a@1', { displayTitle: 'Design review', calendarName: 'Work', calendarAttendees: ['Ada', 'Grace'] }), meeting('evt-b@1')])
    const first = cards()[0]
    expect(first.querySelector('.meeting-title')?.textContent).toBe('Design review')
    expect(first.textContent).toContain('Calendar: Work')
    expect(Array.from(first.querySelectorAll('.meeting-attendee-chip')).map((chip) => chip.textContent)).toEqual(['Ada', 'Grace'])
    expect(cards()).toHaveLength(2)
  })

  it('names the app on each card only when it adds information beyond the title', () => {
    show([meeting('a', { displayTitle: 'Zoom', appName: 'Zoom' }), meeting('b', { displayTitle: 'Standup', appName: 'Zoom' })])
    const [same, different] = cards()
    expect(same.querySelector('.meeting-detection-badge')).toBeNull()
    expect(different.querySelector('.meeting-detection-badge')?.textContent).toBe('Zoom')
  })

  it('asks the host to resize to the measured height again when the stack changes', () => {
    show([meeting('a')])
    const afterOne = state.requestResize.mock.calls.length
    show([meeting('a'), meeting('b')])
    expect(state.requestResize.mock.calls.length).toBeGreaterThan(afterOne)
    expect(state.requestResize.mock.calls[state.requestResize.mock.calls.length - 1]?.[0]).toBe(340)
  })

  it('widens the panel with the text size so enlarged text wraps as it does at 100%', () => {
    act(() => { state.themeHandler?.({ ...config.theme, textScale: 1.25 }, config.fonts) })
    show([meeting('a')])
    expect(state.requestResize.mock.calls[state.requestResize.mock.calls.length - 1]?.[0]).toBe(425)
    act(() => { state.themeHandler?.({ ...config.theme, textScale: 0.9 }, config.fonts) })
    expect(state.requestResize.mock.calls[state.requestResize.mock.calls.length - 1]?.[0]).toBe(340)
  })

  it('keeps a very long title and many attendees inside their card', () => {
    show([meeting('a', { displayTitle: 'A'.repeat(300), calendarAttendees: Array.from({ length: 40 }, (_, index) => `Person ${index}`) })])
    const card = cards()[0]
    expect(card.querySelector('.meeting-title')?.getAttribute('title')).toBe('A'.repeat(300))
    expect(card.querySelectorAll('.meeting-attendee-chip')).toHaveLength(40)
  })
})

describe('headerLabel', () => {
  it('counts only when more than one meeting is showing', () => {
    expect(headerLabel(0)).toBe('Meeting/call detected')
    expect(headerLabel(1)).toBe('Meeting/call detected')
    expect(headerLabel(2)).toBe('2 meetings/calls detected')
  })
})
