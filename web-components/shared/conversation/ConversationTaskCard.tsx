import AnimatedBubble from '@shared/bubble/AnimatedBubble'
import './conversation-task-card.css'

export type ConversationTaskLifecycle = 'pending' | 'running' | 'completed' | 'failed' | 'canceled'

export interface ConversationTaskCardProps {
  lifecycle: ConversationTaskLifecycle
  /** The task is waiting for the person, so the card takes the amber "your turn" treatment and is announced as an alert. */
  needsAttention?: boolean
  /** What the task is, for example "Summarize the notes". */
  label: string
  /** The one line that says where it stands. */
  detail?: string
  /** The latest things the task did, newest last. */
  steps?: readonly { key: string; text: string }[]
  openLabel: string
  onOpen: () => void
}

const TERMINAL_GLYPH: Record<string, string> = {
  completed: '\u2713',
  failed: '!',
  canceled: '\u29B8',
}

const LIVE_BUBBLE_SIZE = 44

/** A task as the Conversation window draws one inside a reply: the live bubble while it runs, a glyph once it ends, the label and status, and a link to the task's own window. */
export default function ConversationTaskCard({ lifecycle, needsAttention = false, label, detail, steps = [], openLabel, onOpen }: ConversationTaskCardProps) {
  const terminal = lifecycle === 'completed' || lifecycle === 'failed' || lifecycle === 'canceled'
  return (
    <div
      className={`conversation-task-card conversation-task-card--${lifecycle}${needsAttention ? ' conversation-task-card--attention' : ''}`}
      role={needsAttention ? 'alert' : 'status'}
      aria-label={label}
    >
      {terminal ? (
        <span className="conversation-task-card__icon" aria-hidden="true">
          <span className="conversation-task-card__glyph">{TERMINAL_GLYPH[lifecycle]}</span>
        </span>
      ) : (
        <span className="conversation-task-card__icon conversation-task-card__icon--live" aria-hidden="true">
          <AnimatedBubble
            size={LIVE_BUBBLE_SIZE}
            mode="processing"
            title={needsAttention ? 'Needs your input' : 'Working on it'}
            baseColor={needsAttention ? 'var(--warning-base)' : 'var(--processing-base)'}
            accentColor={needsAttention ? '#FFFFFF' : 'var(--processing-accent)'}
            accentDeepen={0.55}
          />
        </span>
      )}
      <div className="conversation-task-card__body">
        <span className="conversation-task-card__label">{label}</span>
        {detail ? <span className="conversation-task-card__detail">{detail}</span> : null}
        {steps.length > 0 ? (
          <ul className="conversation-task-card__steps" aria-label="Latest steps">
            {steps.map((step) => <li key={step.key}>{step.text}</li>)}
          </ul>
        ) : null}
      </div>
      <button type="button" className="conversation-task-card__link" onClick={onOpen}>{openLabel}</button>
    </div>
  )
}
