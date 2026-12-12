import type { ReactNode } from 'react'
import basilLogo from '../assets/basil-logo.png'
import './conversation-message.css'

export type ConversationRole = 'user' | 'assistant'

/** `classic` is the role chip and bubble. `card` draws a Basil turn as the card an agent task Result is drawn as, a header band holding the name and the turn's actions above the answer with one even accent border and a soft glow, and draws the person's turn as a plain bubble. Both card turns keep an avatar beside them: the Basil app icon for Basil and a person portrait for the person. */
export type ConversationPresentation = 'classic' | 'card'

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
  presentation?: ConversationPresentation
  /** The name in the header band of a card turn. Only a `card` Basil turn shows it. */
  bandLabel?: string
  /** Sits at the end of the header band of a card turn, for example the copy buttons. */
  bandActions?: ReactNode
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

/** The avatar beside a card turn from Basil: the same colorful app icon the Dock shows. */
function BasilAvatar() {
  return (
    <span className="conversation-message__avatar conversation-message__avatar--basil" aria-hidden="true">
      <img src={basilLogo} alt="" draggable={false} />
    </span>
  )
}

/** The avatar beside a card turn from the person: a head and shoulders portrait on a filled circle, clipped to the circle by the span. */
function PersonAvatar() {
  return (
    <span className="conversation-message__avatar conversation-message__avatar--person" aria-hidden="true">
      <svg viewBox="0 0 28 28" focusable="false">
        <circle cx="14" cy="11" r="4.8" />
        <ellipse cx="14" cy="25.5" rx="9.5" ry="7.8" />
      </svg>
    </span>
  )
}

/** One turn in a conversation, laid out as the Conversation window lays out its own: Basil on the left behind a "B" chip, the person on the right behind a person chip. */
export default function ConversationMessage({
  role,
  label,
  bubble,
  above,
  below,
  footer,
  messageId,
  streamStable = false,
  presentation = 'classic',
  bandLabel = 'Basil',
  bandActions,
}: ConversationMessageProps) {
  const isCard = presentation === 'card'
  const hasBubble = bubble !== undefined && bubble !== null
  const cardBand = isCard && role === 'assistant'
  return (
    <article
      className={`conversation-message conversation-message--${role}${isCard ? ' conversation-message--card' : ''}${streamStable ? ' conversation-message--stream-stable' : ''}`}
      data-message-id={messageId}
      aria-label={label}
    >
      {role === 'assistant' ? (isCard ? <BasilAvatar /> : <span className="conversation-message__icon" aria-hidden="true">B</span>) : null}
      <div className="conversation-message__column">
        {above}
        {hasBubble && cardBand ? (
          <div className="conversation-message__bubble">
            <div className="conversation-message__band">
              <span className="conversation-message__band-label">{bandLabel}</span>
              {bandActions}
            </div>
            <div className="conversation-message__body">{bubble}</div>
          </div>
        ) : null}
        {hasBubble && !cardBand ? <div className="conversation-message__bubble">{bubble}</div> : null}
        {below}
        {footer ? <div className="conversation-message__footer">{footer}</div> : null}
      </div>
      {role === 'user' ? (isCard ? <PersonAvatar /> : <PersonIcon />) : null}
    </article>
  )
}
