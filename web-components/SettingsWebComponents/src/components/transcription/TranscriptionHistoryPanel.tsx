import { useEffect, useRef, useState } from 'react'
import {
  notifyTranscriptionHistoryReady,
  onTranscriptionHistoryEvent,
  requestDeleteTranscription,
  requestPlayAudio,
  requestRetranscribe,
  requestSeekAudio,
  requestSetSearchText,
  requestSetTimeFrame,
  requestStopAudio,
} from '../../services/transcription/transcriptionHistoryBridge'
import { LIST_ITEM_KEY_ATTRIBUTE, useListReorderAnimation } from '@shared/motion/useListReorderAnimation'
import { TranscriptionHistoryItem } from './TranscriptionHistoryItem'
import type { TranscriptionHistoryFields, TranscriptionHistoryTimeFrameOption } from '../../types'

interface PlaybackProgressState {
  transcriptionId: string
  positionSeconds: number
  durationSeconds: number
}

type HistoryPanelIconKind = 'clear' | 'search' | 'waveform'
const SEARCH_IDLE_DELAY_MS = 500
/** A row pushed farther than this takes its new place at once, so a filter change does not sweep the whole list across the page. */
const ROW_SLIDE_LIMIT_PX = 600
/** Rows that leave at once past this count simply disappear instead of each leaving a fading copy. */
const ROW_LEAVING_COPY_LIMIT = 8

function HistoryPanelIcon({ kind }: { kind: HistoryPanelIconKind }) {
  if (kind === 'search') return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="5.5" /><path d="m15 15 4.5 4.5" /></svg>
  if (kind === 'clear') return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="m9 9 6 6m0-6-6 6" /></svg>
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13v-2M7.5 17V7M11 20V4M14.5 17V7M18 13v-2M21 16V8" /></svg>
}

export function TranscriptionHistoryPanel() {
  const [fields, setFields] = useState<TranscriptionHistoryFields | null>(null)
  const [timeFrameOptions, setTimeFrameOptions] = useState<TranscriptionHistoryTimeFrameOption[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [lastError, setLastError] = useState<string | null>(null)
  const [pendingRowAction, setPendingRowAction] = useState<{ requestId: string; transcriptionId: string } | null>(null)
  const [searchText, setSearchText] = useState('')
  const [playbackProgress, setPlaybackProgress] = useState<PlaybackProgressState | null>(null)
  const pendingRowActionRef = useRef<{ requestId: string; transcriptionId: string } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  pendingRowActionRef.current = pendingRowAction

  // A transcription that arrives while this page is open fades in at the top while the rows below slide down; rows that leave, such as after a delete or a filter change, fade out.
  const rowIds = (fields?.transcriptions ?? []).map((record) => record.id)
  useListReorderAnimation(listRef, rowIds, { maxSlidePx: ROW_SLIDE_LIMIT_PX, maxLeavingCopies: ROW_LEAVING_COPY_LIMIT })

  useEffect(() => {
    const unsubscribe = onTranscriptionHistoryEvent((event) => {
      if (event.type === 'init' || event.type === 'snapshot') {
        setFields(event)
        setLoadError(null)
        if (event.type === 'init') {
          setSearchText(event.searchText)
          setTimeFrameOptions(event.timeFrameOptions)
        }
        return
      }
      if (event.type === 'playbackProgress') {
        setPlaybackProgress({
          transcriptionId: event.transcriptionId,
          positionSeconds: event.positionSeconds,
          durationSeconds: event.durationSeconds,
        })
        return
      }
      if (event.type === 'loadError') {
        setLoadError(event.message)
        return
      }
      if (event.type === 'intentResult') {
        if (event.requestId === pendingRowActionRef.current?.requestId) {
          pendingRowActionRef.current = null
          setPendingRowAction(null)
        }
        setLastError(event.status === 'error' ? event.message ?? 'The action failed.' : null)
      }
    })
    notifyTranscriptionHistoryReady()
    return unsubscribe
  }, [])

  // Progress belongs to the row that is playing; once playback stops or moves to another row, the old position is stale.
  const currentlyPlayingId = fields?.currentlyPlayingId ?? null
  useEffect(() => {
    setPlaybackProgress((current) => (current && current.transcriptionId === currentlyPlayingId ? current : null))
  }, [currentlyPlayingId])

  const nativeSearchText = fields?.searchText
  useEffect(() => {
    if (nativeSearchText === undefined || searchText === nativeSearchText) return
    const timeoutId = window.setTimeout(() => requestSetSearchText(searchText), SEARCH_IDLE_DELAY_MS)
    return () => window.clearTimeout(timeoutId)
  }, [nativeSearchText, searchText])

  if (loadError) {
    return <div className="transcription-history-error">{loadError}</div>
  }

  if (!fields) {
    return <div className="transcription-history-loading">Loading transcription history…</div>
  }

  function beginRowAction(transcriptionId: string, request: () => string) {
    if (pendingRowActionRef.current) return
    setLastError(null)
    const requestId = request()
    pendingRowActionRef.current = { requestId, transcriptionId }
    setPendingRowAction({ requestId, transcriptionId })
  }

  return (
    <div className="transcription-history-panel">
      <div className="transcription-history-time-frame" role="tablist">
        {timeFrameOptions.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={fields.timeFrameId === option.id}
            className={`transcription-history-time-frame-tab${fields.timeFrameId === option.id ? ' transcription-history-time-frame-tab-active' : ''}`}
            onClick={() => requestSetTimeFrame(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>

      <div className="transcription-history-search-field">
        <HistoryPanelIcon kind="search" />
        <input
          type="search"
          className="transcription-history-search"
          placeholder="Search transcriptions…"
          value={searchText}
          onChange={(event) => setSearchText(event.target.value)}
        />
        {searchText && (
          <button
            type="button"
            className="transcription-history-search-clear"
            aria-label="Clear transcription search"
            title="Clear search"
            onClick={() => setSearchText('')}
          >
            <HistoryPanelIcon kind="clear" />
          </button>
        )}
      </div>

      {fields.isLoading && fields.transcriptions.length === 0 ? (
        <div className="transcription-history-loading">Loading…</div>
      ) : fields.transcriptions.length === 0 ? (
        <div className="transcription-history-empty">
          <HistoryPanelIcon kind="waveform" />
          <div>
            <p className="transcription-history-empty-title">No transcriptions found</p>
            <p className="transcription-settings-hint">Transcriptions will appear here after you use the voice transcription feature.</p>
          </div>
        </div>
      ) : (
        <div ref={listRef} className="transcription-history-list basil-refresh-region" aria-busy={fields.isLoading ? true : undefined}>
          {fields.transcriptions.map((record) => (
            <div key={record.id} className="transcription-history-row" {...{ [LIST_ITEM_KEY_ATTRIBUTE]: record.id }}>
              <TranscriptionHistoryItem
                record={record}
                isPlaying={fields.currentlyPlayingId === record.id}
                isRetranscribing={fields.activeRetranscriptionId === record.id}
                actionPending={pendingRowAction?.transcriptionId === record.id}
                progressMessage={fields.activeRetranscriptionId === record.id ? fields.retranscriptionProgressMessage : null}
                progressFraction={fields.activeRetranscriptionId === record.id ? fields.retranscriptionProgressFraction : null}
                availableRetranscriptionModels={fields.availableRetranscriptionModels}
                currentGlobalTranscriptionModelId={fields.currentGlobalTranscriptionModelId}
                playbackProgress={playbackProgress?.transcriptionId === record.id ? playbackProgress : null}
                onSeek={(seconds) => requestSeekAudio(record.id, seconds)}
                onPlay={() => beginRowAction(record.id, () => requestPlayAudio(record.id))}
                onStop={() => beginRowAction(record.id, requestStopAudio)}
                onRetranscribe={(modelId) => beginRowAction(record.id, () => requestRetranscribe(record.id, modelId))}
                onDelete={() => beginRowAction(record.id, () => requestDeleteTranscription(record.id))}
              />
            </div>
          ))}
        </div>
      )}

      {pendingRowAction && <p className="transcription-history-loading" role="status">Updating transcription…</p>}
      {fields.error && <div className="transcription-history-error">{fields.error}</div>}
      {lastError && <div className="transcription-history-error">{lastError}</div>}
    </div>
  )
}
