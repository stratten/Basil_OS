import { useEffect, useState } from 'react'
import ConversationMessage from '@shared/conversation/ConversationMessage'
import ConversationTaskCard, { type ConversationTaskLifecycle } from '@shared/conversation/ConversationTaskCard'
import AnimatedBubble from '@shared/bubble/AnimatedBubble'
import { timelineEntryReadableText } from '@shared/status/activityText'
import type { RunPhase } from '@shared/status/runPhase'
import { usePacedLiveText } from '@shared/motion/usePacedLiveText'
import AgentTaskActiveIndicator from '@shared/status/AgentTaskActiveIndicator'
import { useDateDisplayPreferences } from '@shared/format/dateDisplayStore'
import type { FeedRow } from '../../app/feedRows'
import SpeechMarkdown from './SpeechMarkdown'
import { actionStatusText, formatTurnTime, HEARING_PLACEHOLDER, OPEN_TASK_LABEL, OVERHEARD_LABEL, speakerName, THINKING_LABEL } from '../../app/voiceModeText'

const THINKING_BUBBLE_SIZE = 22

interface SpeechRowProps {
  row: Extract<FeedRow, { kind: 'user' | 'assistant' }>
  /** True for a line that arrived while the pane was open, so it is revealed a word at a time instead of appearing whole. */
  reveal: boolean
}

/** One thing said, as a turn in the conversation. A line that arrives whole is released word by word at a steady pace, the way the other live surfaces show text. */
export function SpeechRow({ row, reveal }: SpeechRowProps) {
  // The pacing hook shows text that is already there when it first renders in full, so a revealed line starts empty and takes its text on the next render.
  const [target, setTarget] = useState(reveal ? '' : row.text)
  useEffect(() => setTarget(row.text), [row.text])
  const { text } = usePacedLiveText(row.key, target, reveal)
  const dateDisplay = useDateDisplayPreferences()
  const time = formatTurnTime(row.at, dateDisplay)
  return (
    <ConversationMessage
      role={row.kind}
      label={`${speakerName(row.kind)} at ${time}`}
      bubble={<SpeechMarkdown content={text} variant={row.kind} />}
      footer={<time dateTime={new Date(row.at * 1000).toISOString()}>{time}</time>}
    />
  )
}

/** Ambient speech that was transcribed and passed over, exactly as it was heard, with the reason. It is shown so a person can see how Basil misheard them and say it again more clearly. */
export function OverheardRow({ row }: { row: Extract<FeedRow, { kind: 'overheard' }> }) {
  const dateDisplay = useDateDisplayPreferences()
  const time = formatTurnTime(row.at, dateDisplay)
  return (
    <div className="vm-overheard" role="note" aria-label={`${OVERHEARD_LABEL} at ${time}`}>
      <span className="vm-overheard-text">{`\u201C${row.text}\u201D`}</span>
      <span className="vm-overheard-note">{row.note}</span>
    </div>
  )
}

/** The person is speaking and nothing has been written down yet. */
export function HearingRow() {
  return (
    <ConversationMessage
      role="user"
      label={`${speakerName('user')}, speaking`}
      bubble={<span className="conversation-message__placeholder">{HEARING_PLACEHOLDER}</span>}
    />
  )
}

/** Basil is working out a reply, drawn as the Conversation window draws a reply that is still loading. */
export function ThinkingRow() {
  return (
    <ConversationMessage
      role="assistant"
      label="Basil, thinking"
      bubble={(
        <span className="conversation-message__placeholder">
          <AnimatedBubble size={THINKING_BUBBLE_SIZE} mode="processing" title="" baseColor="var(--processing-base)" accentColor="var(--processing-accent)" accentDeepen={0.55} />
          {THINKING_LABEL}
        </span>
      )}
    />
  )
}

type ActivityTone = 'working' | 'done' | 'failed'

function ActivityMark({ tone }: { tone: ActivityTone }) {
  if (tone === 'working') return <AgentTaskActiveIndicator status="processing" />
  return <span className={`vm-activity-glyph vm-activity-glyph--${tone}`} aria-hidden="true">{tone === 'done' ? '\u2713' : '!'}</span>
}

function ActivityLine({ tone, label, status }: { tone: ActivityTone; label: string; status: string }) {
  return (
    <div className={`vm-activity vm-activity--${tone}`}>
      <ActivityMark tone={tone} />
      <span className="vm-activity-label">{label}</span>
      <span className="vm-activity-status">{status}</span>
    </div>
  )
}

/** A tool call Basil made while working out a reply. */
export function ActionRow({ label, status }: { label: string; status: ActivityTone }) {
  return <ActivityLine tone={status} label={label} status={actionStatusText(status)} />
}

/** A task that finished on its own, after the conversation moved on. */
export function NoticeRow({ label, ok }: { label: string; ok: boolean }) {
  return <ActivityLine tone={ok ? 'done' : 'failed'} label={label} status={ok ? 'Finished' : "Didn't finish"} />
}

/** A request that could not be carried out, with the reason Basil gives. */
export function ErrorRow({ text }: { text: string }) {
  return (
    <div className="vm-activity vm-activity--failed vm-activity--error" role="alert">
      <ActivityMark tone="failed" />
      <span className="vm-activity-label">{text}</span>
    </div>
  )
}

function lifecycleOf(phase: RunPhase): ConversationTaskLifecycle {
  switch (phase.kind) {
    case 'settled': return phase.outcome === 'failed' ? 'failed' : 'completed'
    case 'canceled': return 'canceled'
    case 'paused': return 'pending'
    default: return 'running'
  }
}

interface TaskRowProps {
  row: Extract<FeedRow, { kind: 'task' }>
  onOpenTask: (taskId: string) => void
}

/** A task Basil started, drawn as the Conversation window draws one inside a reply. Its state is read by the same rules as every other window that draws a task, and its latest steps come from the same activity trail. */
export function TaskRow({ row, onOpenTask }: TaskRowProps) {
  return (
    <ConversationMessage
      role="assistant"
      label={`Basil: ${row.label}`}
      above={(
        <ConversationTaskCard
          lifecycle={lifecycleOf(row.phase)}
          needsAttention={row.phase.kind === 'awaiting'}
          label={row.label}
          detail={row.phase.label}
          steps={row.steps.map((step, index) => ({ key: step.id ?? `${index}-${step.content}`, text: timelineEntryReadableText(step) }))}
          openLabel={OPEN_TASK_LABEL}
          onOpen={() => onOpenTask(row.taskId)}
        />
      )}
    />
  )
}
