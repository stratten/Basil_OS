// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { TranscriptionHistoryPanel } from './TranscriptionHistoryPanel'
import { applyHostDateDisplayPreferences } from '@shared/format/dateDisplayStore'
import type { TranscriptionModelOptionFields, TranscriptionRecordFields } from '../../types'

let container: HTMLElement
let root: Root
let postMessage: ReturnType<typeof vi.fn>

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

const BASE_FIELDS = {
  isLoading: false,
  error: null,
  timeFrameId: 'week' as const,
  searchText: '',
  currentlyPlayingId: null,
  activeRetranscriptionId: null,
  retranscriptionProgressMessage: null,
  retranscriptionProgressFraction: null,
  currentGlobalTranscriptionModelId: 'whisper-1',
  availableRetranscriptionModels: [] as TranscriptionModelOptionFields[],
  transcriptions: [] as TranscriptionRecordFields[],
}

function initEvent(overrides: Partial<typeof BASE_FIELDS> = {}) {
  return {
    type: 'init' as const,
    protocolVersion: 1 as const,
    ...BASE_FIELDS,
    ...overrides,
    timeFrameOptions: [{ id: 'week' as const, label: '7 Days' }, { id: 'all' as const, label: 'All Time' }],
  }
}

beforeEach(() => {
  postMessage = vi.fn()
  window.webkit = { messageHandlers: { basilTranscriptionHistoryBridge: { postMessage } } }
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<TranscriptionHistoryPanel />) })
})

afterEach(() => {
  applyHostDateDisplayPreferences(undefined)
  act(() => { root.unmount() })
  container.remove()
  vi.useRealTimers()
})

describe('TranscriptionHistoryPanel', () => {
  it('shows the empty state when there are no transcriptions', () => {
    act(() => { window.basilTranscriptionHistory!.onEvent(initEvent()) })
    expect(container.querySelector('.transcription-history-empty')).not.toBeNull()
  })

  it('renders a row per transcription and sends requestPlayAudio when Play is clicked', () => {
    act(() => {
      window.basilTranscriptionHistory!.onEvent(initEvent({
        transcriptions: [{
          id: 'tx-1',
          recordedAt: '2026-09-02T14:30:00',
          lastTranscribedAt: null,
          formattedDuration: '0:42',
          displayText: 'Hello world',
          modelName: 'whisper-1',
          status: 'completed',
          errorMessage: null,
        }],
      }))
    })
    const items = container.querySelectorAll('.transcription-history-item')
    expect(items.length).toBe(1)
    const playButton = Array.from(items[0].querySelectorAll('button')).find((b) => b.textContent === 'Play')!
    act(() => { playButton.click() })
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestPlayAudio', transcriptionId: 'tx-1' }))
  })

  it('writes the recorded and last transcribed times in the user\'s chosen format, reading a SQLite timestamp as UTC', () => {
    act(() => applyHostDateDisplayPreferences({ style: 'absolute', dateFormat: 'dmy_numeric', timeFormat: '24h' }))
    act(() => {
      window.basilTranscriptionHistory!.onEvent(initEvent({
        transcriptions: [{
          id: 'tx-1',
          recordedAt: '2026-09-02T14:30:00',
          lastTranscribedAt: '2026-09-04 09:15:00',
          formattedDuration: '0:42',
          displayText: 'Hello world',
          modelName: 'whisper-1',
          status: 'completed',
          errorMessage: null,
        }],
      }))
    })
    const utcInstant = new Date(Date.UTC(2026, 8, 4, 9, 15, 0))
    const pad = (n: number) => String(n).padStart(2, '0')
    const expectedLast = `${pad(utcInstant.getDate())}/${pad(utcInstant.getMonth() + 1)}/2026 ${pad(utcInstant.getHours())}:${pad(utcInstant.getMinutes())}`
    expect(container.querySelector('.transcription-history-item-date')?.textContent).toBe('Recorded 02/09/2026 14:30')
    expect(container.querySelector('.transcription-history-item-last-transcribed')?.textContent).toBe(`Last transcribed ${expectedLast}`)
  })

  describe('playback progress', () => {
    const record = {
      id: 'tx-1',
      recordedAt: '2026-09-02T14:30:00',
      lastTranscribedAt: null,
      formattedDuration: '2:05',
      displayText: 'Hello world',
      modelName: 'whisper-1',
      status: 'completed' as const,
      errorMessage: null,
    }
    const playing = (id: string | null) => ({ currentlyPlayingId: id, transcriptions: [record, { ...record, id: 'tx-2' }] }) as never

    function progress(transcriptionId: string, positionSeconds: number, durationSeconds = 125) {
      act(() => { window.basilTranscriptionHistory!.onEvent({ type: 'playbackProgress', transcriptionId, positionSeconds, durationSeconds }) })
    }

    it('shows a loading bar for the playing row before the first progress event, then the position', () => {
      act(() => { window.basilTranscriptionHistory!.onEvent(initEvent(playing('tx-1'))) })
      expect(container.querySelectorAll('.transcription-playback')).toHaveLength(1)
      expect(container.querySelector('[role="slider"]')).toBeNull()
      progress('tx-1', 30)
      expect(container.querySelector('.transcription-playback-elapsed')?.textContent).toBe('0:30')
      expect(container.querySelector('.transcription-playback-total')?.textContent).toBe('2:05')
    })

    it('shows no bar when nothing is playing and ignores progress for a row that is not playing', () => {
      act(() => { window.basilTranscriptionHistory!.onEvent(initEvent(playing(null))) })
      progress('tx-1', 30)
      expect(container.querySelector('.transcription-playback')).toBeNull()
    })

    it('hides the bar when a snapshot says playback stopped, and does not reuse a stale position for another row', () => {
      act(() => { window.basilTranscriptionHistory!.onEvent(initEvent(playing('tx-1'))) })
      progress('tx-1', 90)
      act(() => { window.basilTranscriptionHistory!.onEvent({ ...initEvent(playing(null)), type: 'snapshot' } as never) })
      expect(container.querySelector('.transcription-playback')).toBeNull()
      act(() => { window.basilTranscriptionHistory!.onEvent({ ...initEvent(playing('tx-2')), type: 'snapshot' } as never) })
      expect(container.querySelectorAll('.transcription-playback')).toHaveLength(1)
      expect(container.querySelector('[role="slider"]')).toBeNull()
    })

    it('keeps a progress event that arrives before the snapshot naming its row', () => {
      act(() => { window.basilTranscriptionHistory!.onEvent(initEvent(playing(null))) })
      progress('tx-2', 12)
      act(() => { window.basilTranscriptionHistory!.onEvent({ ...initEvent(playing('tx-2')), type: 'snapshot' } as never) })
      expect(container.querySelector('.transcription-playback-elapsed')?.textContent).toBe('0:12')
    })

    it('sends requestSeekAudio for the playing row without locking the row actions', () => {
      act(() => { window.basilTranscriptionHistory!.onEvent(initEvent(playing('tx-1'))) })
      progress('tx-1', 0, 100)
      const slider = container.querySelector<HTMLElement>('[role="slider"]')!
      act(() => { slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
      expect(postMessage).toHaveBeenCalledWith({ type: 'requestSeekAudio', transcriptionId: 'tx-1', seconds: 100 })
      act(() => { slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })) })
      expect(postMessage.mock.calls.filter(([message]) => message.type === 'requestSeekAudio')).toHaveLength(2)
      expect(container.querySelector('[role="status"][class="transcription-history-loading"]')).toBeNull()
    })
  })

  describe('when a transcription arrives while the history is open', () => {
    const record = (id: string): TranscriptionRecordFields => ({
      id,
      recordedAt: '2026-09-02T14:30:00',
      lastTranscribedAt: null,
      formattedDuration: '0:42',
      displayText: `text ${id}`,
      modelName: 'whisper-1',
      status: 'completed',
      errorMessage: null,
    })
    const snapshot = (ids: string[]) => ({ type: 'snapshot' as const, ...BASE_FIELDS, transcriptions: ids.map(record), timeFrameOptions: undefined })
    let animate: ReturnType<typeof vi.fn>

    beforeEach(() => {
      animate = vi.fn(() => ({}))
      Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, writable: true, value: animate })
    })

    afterEach(() => {
      delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate
    })

    it('does not animate the rows of the first load', () => {
      act(() => { window.basilTranscriptionHistory!.onEvent(initEvent({ transcriptions: [record('a'), record('b')] })) })
      expect(animate).not.toHaveBeenCalled()
    })

    it('fades in only the new row at the top and keeps every row keyed by its id', () => {
      act(() => { window.basilTranscriptionHistory!.onEvent(initEvent({ transcriptions: [record('a'), record('b')] })) })
      act(() => { window.basilTranscriptionHistory!.onEvent(snapshot(['new', 'a', 'b'])) })
      const rows = Array.from(container.querySelectorAll<HTMLElement>('.transcription-history-row'))
      expect(rows.map((row) => row.getAttribute('data-flip-key'))).toEqual(['new', 'a', 'b'])
      const enteringRows = animate.mock.contexts.map((context) => (context as HTMLElement).getAttribute('data-flip-key'))
      expect(enteringRows).toEqual(['new'])
      expect(animate.mock.calls[0][0]).toEqual([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }])
    })

    it('does not animate when the host sends the same rows again', () => {
      act(() => { window.basilTranscriptionHistory!.onEvent(initEvent({ transcriptions: [record('a')] })) })
      act(() => { window.basilTranscriptionHistory!.onEvent(snapshot(['a'])) })
      expect(animate).not.toHaveBeenCalled()
    })

    it('does not animate when the reader prefers reduced motion', () => {
      window.matchMedia = ((query: string) => ({ matches: true, media: query })) as unknown as typeof window.matchMedia
      try {
        act(() => { window.basilTranscriptionHistory!.onEvent(initEvent({ transcriptions: [record('a')] })) })
        act(() => { window.basilTranscriptionHistory!.onEvent(snapshot(['new', 'a'])) })
        expect(animate).not.toHaveBeenCalled()
        expect(container.querySelectorAll('.transcription-history-row').length).toBe(2)
      } finally {
        delete (window as unknown as { matchMedia?: unknown }).matchMedia
      }
    })
  })

  it('requires a second click to confirm delete', () => {
    act(() => {
      window.basilTranscriptionHistory!.onEvent(initEvent({
        transcriptions: [{
          id: 'tx-1',
          recordedAt: '2026-09-02T14:30:00',
          lastTranscribedAt: null,
          formattedDuration: '0:42',
          displayText: 'Hello world',
          modelName: 'whisper-1',
          status: 'completed',
          errorMessage: null,
        }],
      }))
    })
    const deleteButton = container.querySelector<HTMLButtonElement>('.transcription-history-delete-button')!
    expect(deleteButton.textContent).toBe('Delete')
    act(() => { deleteButton.click() })
    expect(deleteButton.textContent).toBe('Confirm Delete?')
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'requestDeleteTranscription' }))
    act(() => { deleteButton.click() })
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestDeleteTranscription', transcriptionId: 'tx-1' }))
    expect(deleteButton.disabled).toBe(true)
    act(() => { deleteButton.click() })
    expect(postMessage.mock.calls.filter(([message]) => message.type === 'requestDeleteTranscription')).toHaveLength(1)
  })

  it('sends one search request after 500 ms of idle typing', () => {
    vi.useFakeTimers()
    act(() => { window.basilTranscriptionHistory!.onEvent(initEvent()) })
    const search = container.querySelector<HTMLInputElement>('.transcription-history-search')!
    act(() => {
      setNativeInputValue(search, 'meet')
      vi.advanceTimersByTime(300)
      setNativeInputValue(search, 'meeting')
      vi.advanceTimersByTime(499)
    })
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'requestSetSearchText' }))
    expect(search.value).toBe('meeting')
    act(() => { vi.advanceTimersByTime(1) })
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestSetSearchText', text: 'meeting' }))
    expect(postMessage.mock.calls.filter(([message]) => message.type === 'requestSetSearchText')).toHaveLength(1)
  })

  it('clears an active search through the accessible icon control', () => {
    vi.useFakeTimers()
    act(() => { window.basilTranscriptionHistory!.onEvent(initEvent({ searchText: 'meeting' })) })
    const clearButton = container.querySelector<HTMLButtonElement>('[aria-label="Clear transcription search"]')!
    expect(clearButton.querySelector('svg')).not.toBeNull()
    act(() => { clearButton.click() })
    expect(container.querySelector<HTMLInputElement>('.transcription-history-search')!.value).toBe('')
    act(() => { vi.advanceTimersByTime(500) })
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestSetSearchText', text: '' }))
  })

  it('offers retranscription models in an action menu and sends the chosen ID', () => {
    act(() => {
      window.basilTranscriptionHistory!.onEvent(initEvent({
        transcriptions: [{
          id: 'tx-1',
          recordedAt: '2026-09-02T14:30:00',
          lastTranscribedAt: null,
          formattedDuration: '0:42',
          displayText: 'Hello world',
          modelName: 'whisper-1',
          status: 'completed',
          errorMessage: null,
        }],
        availableRetranscriptionModels: [
          { id: 'whisper-1', displayName: 'Whisper', isApiModel: false, provider: null },
          { id: 'whisper-api', displayName: 'Whisper API', isApiModel: true, provider: 'openai' },
        ],
      }))
    })
    const retranscribeButton = container.querySelector<HTMLButtonElement>('[aria-label="Retranscribe"]')!
    act(() => { retranscribeButton.click() })
    expect(container.querySelector('[role="menu"]')?.textContent).toContain('Retranscribe with current model (Whisper)')
    const apiModelButton = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((button) => button.textContent === 'Whisper API')!
    act(() => { apiModelButton.click() })
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'requestRetranscribe', transcriptionId: 'tx-1', modelId: 'whisper-api' }))
  })

  it('closes the retranscription menu when the user clicks outside it', () => {
    act(() => {
      window.basilTranscriptionHistory!.onEvent(initEvent({
        transcriptions: [{
          id: 'tx-1',
          recordedAt: '2026-09-02T14:30:00',
          lastTranscribedAt: null,
          formattedDuration: '0:42',
          displayText: 'Hello world',
          modelName: 'whisper-1',
          status: 'completed',
          errorMessage: null,
        }],
        availableRetranscriptionModels: [{ id: 'whisper-1', displayName: 'Whisper', isApiModel: false, provider: null }],
      }))
    })
    const retranscribeButton = container.querySelector<HTMLButtonElement>('[aria-label="Retranscribe"]')!
    act(() => { retranscribeButton.click() })
    expect(container.querySelector('[role="menu"]')).not.toBeNull()
    act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(container.querySelector('[role="menu"]')).toBeNull()
  })
})
