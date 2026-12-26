import '../constellation/constellation-map-controls.css';
import './pensieve-list-parity.css';

export interface PensieveNeedsYouBarProps {
  /** Items with an open question for the user, and every item waiting on the user, in this view. */
  decisionCount: number;
  waitingCount: number;
  triageActive: boolean;
  onStartTriage: (scope: 'decisions' | 'all') => void;
  onEndTriage: () => void;
  /** Replies and decisions the user has drafted but not sent, across every item. */
  draftCount: number;
  sendingDrafts: boolean;
  onSendDrafts: () => void;
  /** What the last send did, shown beside the button until dismissed. */
  draftMessage: { text: string; isError: boolean } | null;
  onDismissDraftMessage: () => void;
}

/** The row above the list that says what is waiting on the user and offers to step through it or send what was drafted. Renders nothing when there is nothing to say. */
export default function PensieveNeedsYouBar({
  decisionCount,
  waitingCount,
  triageActive,
  onStartTriage,
  onEndTriage,
  draftCount,
  sendingDrafts,
  onSendDrafts,
  draftMessage,
  onDismissDraftMessage,
}: PensieveNeedsYouBarProps) {
  const showTriage = waitingCount > 0 || triageActive;
  // Everything waiting on the user includes the open decisions, so a second button is only useful when it would add items.
  const showTriageAll = waitingCount > decisionCount;
  const showDrafts = draftCount > 0 || draftMessage !== null;
  if (!showTriage && !showDrafts) return null;

  return (
    <div className="pensieve-needs-you" role="group" aria-label="Items waiting on you">
      {showTriage && (triageActive ? (
        <button type="button" className="pensieve-btn pensieve-btn--active" aria-pressed title="Stop stepping through items" onClick={onEndTriage}>
          End triage
        </button>
      ) : (
        <>
          {decisionCount > 0 && (
            <button
              type="button"
              className="pensieve-btn"
              title="Step through the items with an open decision for you, one at a time"
              onClick={() => onStartTriage('decisions')}
            >
              {`Triage decisions (${decisionCount})`}
            </button>
          )}
          {(showTriageAll || decisionCount === 0) && (
            <button
              type="button"
              className="pensieve-btn"
              title="Step through every item waiting on you, open decisions first"
              onClick={() => onStartTriage('all')}
            >
              {`Triage all (${waitingCount})`}
            </button>
          )}
        </>
      ))}
      {draftCount > 0 && (
        <button
          type="button"
          className="pensieve-btn pensieve-btn--active"
          disabled={sendingDrafts}
          title="Review every reply and decision you have drafted, then send them. Decisions under the same task go together in one message."
          onClick={onSendDrafts}
        >
          {sendingDrafts ? 'Sending...' : `Send drafts (${draftCount})`}
        </button>
      )}
      {draftMessage && (
        <span
          className={`constellation-map-controls__status${draftMessage.isError ? ' is-error' : ''}`}
          role={draftMessage.isError ? 'alert' : 'status'}
        >
          {draftMessage.text}
          <button type="button" className="constellation-map-controls__status-close" aria-label="Dismiss message" onClick={onDismissDraftMessage}>
            ×
          </button>
        </span>
      )}
    </div>
  );
}
