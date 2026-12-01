import type { ReactNode } from 'react'
import './conversation-message.css'

export type ConversationRole = 'user' | 'assistant'

export interface ConversationMessageProps {
  role: ConversationRole
  /** Read by assistive technology, for example "You at 2:14 PM". */
  label: string
  /** What goes in the bubble. Leave it out for a turn that is only a card. */
  bubble?: ReactNode
  /** Sits above the bubble in the same column, for example a task card. */
  above?: ReactNode
  /** Sits between the bubble and the footer, for example the files a message carries. */
  below?: ReactNode
  /** Sits under the bubble, for example the time. */
  footer?: ReactNode
  /** Identifies the turn to the surface that owns it, for example so a search can scroll to it. */
  messageId?: string
  /** The turn is a reply that was streamed in, so its column keeps the full width it grew to and the text does not reflow when streaming ends. */
  streamStable?: boolean
}

function PersonIcon() {
  return (
    <span className="conversation-message__icon conversation-message__icon--person" aria-hidden="true">
      <svg viewBox="0 0 20 20" focusable="false">
        <circle cx="10" cy="7" r="3" />
        <path d="M4.5 17c.5-3.3 2.4-5 5.5-5s5 1.7 5.5 5" />
      </svg>
    </span>
  )
}

/** One turn in a conversation, laid out as the Conversation window lays out its own: Basil on the left behind a "B" chip, the person on the right behind a person chip. */
export default function ConversationMessage({ role, label, bubble, above, below, footer, messageId, streamStable = false }: ConversationMessageProps) {
  return (
    <article
      className={`conversation-message conversation-message--${role}${streamStable ? ' conversation-message--stream-stable' : ''}`}
      data-message-id={messageId}
      aria-label={label}
    >
      {role === 'assistant' ? <span className="conversation-message__icon" aria-hidden="true">B</span> : null}
      <div className="conversation-message__column">
        {above}
        {bubble !== undefined && bubble !== null ? <div className="conversation-message__bubble">{bubble}</div> : null}
        {below}
        {footer ? <div className="conversation-message__footer">{footer}</div> : null}
      </div>
      {role === 'user' ? <PersonIcon /> : null}
    </article>
  )
}
