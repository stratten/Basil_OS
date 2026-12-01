import { useEffect, useMemo, useRef, useState } from 'react'
import { useListReorderAnimation } from '@shared/motion/useListReorderAnimation'
import { useStickToBottom } from '@shared/motion/useStickToBottom'
import PresenceRegion from '@shared/motion/PresenceRegion'
import NewItemsPill from '@shared/status/NewItemsPill'
import { buildFeedRows, type FeedRow } from '../../app/feedRows'
import { emptyFeedText, STOPPED_STRIP_TEXT } from '../../app/voiceModeText'
import type { VoiceSessionState } from '../../app/voiceSessionReducer'
import type { HostState, VoiceModeStatus } from '../../types'
import { Callouts } from './Callouts'
import { ActionRow, ErrorRow, HearingRow, NoticeRow, OverheardRow, SpeechRow, TaskRow, ThinkingRow } from './FeedRows'

const PENDING_USER_KEY = 'pending-user'
const THINKING_KEY = 'thinking'

interface FeedPaneProps {
  feed: VoiceSessionState
  host: HostState
  status: VoiceModeStatus | null
  onOpenTask: (taskId: string) => void
  /** Starts Voice Mode again from the stopped strip. Null when it cannot be started now. */
  onStart: (() => void) | null
}

function renderRow(row: FeedRow, revealKeys: ReadonlySet<string>, onOpenTask: (taskId: string) => void) {
  switch (row.kind) {
    case 'user':
    case 'assistant':
      return <SpeechRow row={row} reveal={revealKeys.has(row.key)} />
    case 'overheard':
      return <OverheardRow row={row} />
    case 'action':
      return <ActionRow label={row.label} status={row.status} />
    case 'task':
      return <TaskRow row={row} onOpenTask={onOpenTask} />
    case 'notice':
      return <NoticeRow label={row.label} ok={row.ok} />
    case 'error':
      return <ErrorRow text={row.text} />
  }
}

/** The conversation as it happens: the person's words, Basil's work, and Basil's replies, one column that follows the newest row until the reader scrolls away. */
export function FeedPane({ feed, host, status, onOpenTask, onStart }: FeedPaneProps) {
  const { live, trails } = feed
  const rows = useMemo(() => buildFeedRows(live, trails), [live, trails])
  const hearing = live.phase === 'hearing' || live.phase === 'transcribing'
  const thinking = live.phase === 'thinking'
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const { isPinned, scrollToBottom } = useStickToBottom(scrollRef, contentRef)

  // Rows that were already there when the state was first read are shown whole. Only rows that arrive while the pane is open are revealed.
  const knownKeys = useRef<Set<string> | null>(null)
  if (knownKeys.current === null && feed.hydrated) knownKeys.current = new Set(rows.map((row) => row.key))
  const revealKeys = useMemo(() => {
    const known = knownKeys.current
    return new Set(rows.filter((row) => known !== null && !known.has(row.key)).map((row) => row.key))
  }, [rows])

  const keys = [...rows.map((row) => row.key), ...(hearing ? [PENDING_USER_KEY] : []), ...(thinking ? [THINKING_KEY] : [])]
  useListReorderAnimation(listRef, keys)

  // A row that arrives while the reader is looking at older ones is counted on the pill instead of pulling the view away.
  const [anchor, setAnchor] = useState<number | null>(null)
  useEffect(() => {
    setAnchor((current) => (isPinned ? null : current ?? keys.length))
    // `keys.length` is read only at the moment the reader leaves the bottom.
  }, [isPinned])
  const unseen = anchor === null ? 0 : Math.max(0, keys.length - anchor)

  const hasCallouts = Boolean(live.question) || live.approvals.length > 0
  const empty = keys.length === 0

  return (
    <div className="vm-feed">
      <PresenceRegion visible={hasCallouts} className="basil-presence vm-callouts">
        <Callouts live={live} />
      </PresenceRegion>
      {feed.retained && (
        <div className="vm-stopped-strip" role="status">
          <span className="vm-stopped-text">{STOPPED_STRIP_TEXT}</span>
          <button type="button" className="vm-button vm-button--primary" disabled={onStart === null} onClick={onStart ?? undefined}>Start Voice Mode</button>
        </div>
      )}
      <div className="vm-feed-frame">
        <div ref={scrollRef} className="vm-feed-scroll">
          <div ref={contentRef} className="vm-feed-content">
            {empty && <p className="vm-empty">{emptyFeedText(host, status)}</p>}
            <ul ref={listRef} className="vm-feed-list" aria-label="Conversation so far" aria-live="polite">
              {rows.map((row) => (
                <li key={row.key} data-flip-key={row.key} className="vm-feed-item basil-presence-enter">
                  {renderRow(row, revealKeys, onOpenTask)}
                </li>
              ))}
              {hearing && (
                <li key={PENDING_USER_KEY} data-flip-key={PENDING_USER_KEY} className="vm-feed-item basil-presence-enter">
                  <HearingRow />
                </li>
              )}
              {thinking && (
                <li key={THINKING_KEY} data-flip-key={THINKING_KEY} className="vm-feed-item basil-presence-enter">
                  <ThinkingRow />
                </li>
              )}
            </ul>
          </div>
        </div>
        <NewItemsPill count={unseen} onClick={scrollToBottom} />
      </div>
    </div>
  )
}
