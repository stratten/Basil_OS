import { useState, type FormEvent } from 'react';
import AgentTaskActiveIndicator from '@shared/status/AgentTaskActiveIndicator';
import HomeMarkdown from '../../../home/HomeMarkdown';
import GraphEntityReplyPanel from '../GraphEntityReplyPanel';
import ReplyLatestResult from '../constellation/ReplyLatestResult';
import type {
  HandedOffTaskStatus,
  SteeringDelegationProposal,
  SteeringNote,
  SteeringReplyDraft,
  SteeringTranscriptState,
  SteeringTurn,
} from './pensieveSteeringTranscript';

interface PensieveSteeringTranscriptViewProps {
  transcript: SteeringTranscriptState;
  isSubmitting: boolean;
  onUndoSteering: () => void;
  onSaveSteeredView: (name: string) => Promise<void>;
  onOpenAgentTask: (agentTaskId: string) => void;
  onStartDelegation: (proposalId: string) => void;
  onDismissDelegation: (proposalId: string) => void;
  onMarkReplyDraft: (draftId: string, status: 'sent' | 'dismissed') => void;
}

const HANDED_OFF_LABELS: Record<HandedOffTaskStatus, string> = {
  running: 'Agent running',
  awaiting_input: 'Waiting on you',
  completed: 'Agent finished',
  failed: 'Agent failed',
  canceled: 'Agent canceled',
};

function HandedOffStatusIcon({ status }: { status: HandedOffTaskStatus }) {
  if (status === 'running') return <AgentTaskActiveIndicator status="processing" />;
  if (status === 'awaiting_input') return <AgentTaskActiveIndicator status="awaitingInput" />;
  return <span className={`pensieve-steer-handoff__dot pensieve-steer-handoff__dot--${status}`} aria-hidden="true" />;
}

function turnBadge(turn: SteeringTurn): string | null {
  if (turn.status === 'failed') return 'Could not complete';
  if (turn.status === 'reshaped') return 'View updated';
  if (turn.handedOff) return 'Handed to agent';
  return null;
}

function NoteEntry({ note, onOpenAgentTask }: { note: SteeringNote; onOpenAgentTask: (agentTaskId: string) => void }) {
  return (
    <li className="pensieve-steer-note">
      <span className="pensieve-steer-note__text">{note.text}</span>
      {note.agentTaskId && (
        <button type="button" className="pensieve-btn pensieve-btn--subtle" onClick={() => onOpenAgentTask(note.agentTaskId!)}>
          Open task
        </button>
      )}
    </li>
  );
}

function DelegationProposalEntry({
  proposal,
  disabled,
  onStart,
  onDismiss,
}: {
  proposal: SteeringDelegationProposal;
  disabled: boolean;
  onStart: (proposalId: string) => void;
  onDismiss: (proposalId: string) => void;
}) {
  const settled = proposal.status === 'started' || proposal.status === 'dismissed';
  return (
    <li className="pensieve-steer-delegation" aria-label="Basil offered to start an agent">
      <span className="pensieve-steer-badge">Basil offered an agent</span>
      {proposal.summary && <p className="pensieve-steer-delegation__summary">{proposal.summary}</p>}
      <p className="pensieve-steer-delegation__prompt">{proposal.prompt}</p>
      {settled ? (
        <span className="pensieve-steer-delegation__status" role="status">
          {proposal.status === 'started' ? 'Started' : 'Not now'}
        </span>
      ) : (
        <div className="pensieve-steer-turn__actions">
          <button
            type="button"
            className="pensieve-btn pensieve-btn--active"
            disabled={disabled || proposal.status === 'starting'}
            onClick={() => onStart(proposal.id)}
          >
            {proposal.status === 'starting' ? 'Starting...' : 'Start'}
          </button>
          <button
            type="button"
            className="pensieve-btn"
            disabled={proposal.status === 'starting'}
            onClick={() => onDismiss(proposal.id)}
          >
            Not now
          </button>
        </div>
      )}
    </li>
  );
}

function ReplyDraftEntry({
  draft,
  onMark,
}: {
  draft: SteeringReplyDraft;
  onMark: (draftId: string, status: 'sent' | 'dismissed') => void;
}) {
  const settled = draft.status !== 'drafted';
  return (
    <li className="pensieve-steer-delegation" aria-label="Basil drafted a reply">
      <span className="pensieve-steer-badge">Basil drafted a reply</span>
      <p className="pensieve-steer-delegation__summary">To {draft.displayName || 'this item'}</p>
      {draft.summary && <p className="pensieve-steer-delegation__prompt">{draft.summary}</p>}
      {settled ? (
        <span className="pensieve-steer-delegation__status" role="status">
          {draft.status === 'sent' ? 'Sent' : 'Dismissed'}
        </span>
      ) : (
        <>
          <ReplyLatestResult entityId={draft.entityId} />
          <GraphEntityReplyPanel
            entityId={draft.entityId}
            initialDraft={draft.draftText}
            compact
            onSent={() => onMark(draft.id, 'sent')}
          />
          <div className="pensieve-steer-turn__actions">
            <button type="button" className="pensieve-btn" onClick={() => onMark(draft.id, 'dismissed')}>
              Dismiss draft
            </button>
          </div>
        </>
      )}
    </li>
  );
}

export default function PensieveSteeringTranscriptView({
  transcript,
  isSubmitting,
  onUndoSteering,
  onSaveSteeredView,
  onOpenAgentTask,
  onStartDelegation,
  onDismissDelegation,
  onMarkReplyDraft,
}: PensieveSteeringTranscriptViewProps) {
  const [saveFormTurnId, setSaveFormTurnId] = useState<string | null>(null);
  const [saveName, setSaveName] = useState('');
  const [savingView, setSavingView] = useState(false);

  const handleConfirmSave = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = saveName.trim();
    if (!trimmed || savingView) return;
    setSavingView(true);
    try {
      await onSaveSteeredView(trimmed);
      setSaveName('');
      setSaveFormTurnId(null);
    } finally {
      setSavingView(false);
    }
  };

  if (transcript.entries.length === 0) {
    return (
      <p className="pensieve-steer-empty">
        Ask Basil to reshape this map, explain what you are looking at, or act on it. Your directions and what came of them stay here for this session.
      </p>
    );
  }

  return (
    <ol className="pensieve-steer-transcript" aria-label="Pensieve assistant history">
      {transcript.entries.map((entry) => {
        if (entry.kind === 'note') {
          return <NoteEntry key={entry.id} note={entry} onOpenAgentTask={onOpenAgentTask} />;
        }
        if (entry.kind === 'reply_draft') {
          return <ReplyDraftEntry key={entry.id} draft={entry} onMark={onMarkReplyDraft} />;
        }
        if (entry.kind === 'delegation') {
          return (
            <DelegationProposalEntry
              key={entry.id}
              proposal={entry}
              disabled={isSubmitting}
              onStart={onStartDelegation}
              onDismiss={onDismissDelegation}
            />
          );
        }
        const isOverrideTurn = transcript.overrideTurnId === entry.id;
        const badge = turnBadge(entry);
        const reply = entry.reply ?? (entry.status === 'answered' ? 'Finished.' : null);
        return (
          <li key={entry.id} className="pensieve-steer-turn">
            <div className="pensieve-steer-message pensieve-steer-message--user">{entry.prompt}</div>
            {entry.status === 'working' ? (
              <div className="pensieve-steer-message pensieve-steer-message--working" role="status" aria-live="polite">
                <span className="pensieve-loading-dot" aria-hidden="true" />
                <span>{entry.progressLabel || 'Analyzing request...'}</span>
              </div>
            ) : (
              <div className={`pensieve-steer-message pensieve-steer-message--assistant${entry.status === 'failed' ? ' pensieve-steer-message--error' : ''}`}>
                {badge && <span className={`pensieve-steer-badge pensieve-steer-badge--${entry.status}`}>{badge}</span>}
                {reply && <HomeMarkdown content={reply} variant="assistant" />}
                {entry.handedOff && (
                  <div className="pensieve-steer-handoff" role="status" aria-live="polite">
                    <HandedOffStatusIcon status={entry.handedOff.status} />
                    <span className="pensieve-steer-handoff__label">{HANDED_OFF_LABELS[entry.handedOff.status]}</span>
                    <button
                      type="button"
                      className="pensieve-btn pensieve-btn--subtle"
                      onClick={() => onOpenAgentTask(entry.handedOff!.agentTaskId)}
                    >
                      Open task
                    </button>
                  </div>
                )}
                {isOverrideTurn && (
                  <div className="pensieve-steer-turn__actions">
                    <button type="button" className="pensieve-btn pensieve-btn--subtle" onClick={onUndoSteering}>
                      Undo
                    </button>
                    <button
                      type="button"
                      className="pensieve-btn pensieve-btn--subtle"
                      onClick={() => setSaveFormTurnId((current) => (current === entry.id ? null : entry.id))}
                    >
                      Save as view
                    </button>
                  </div>
                )}
                {isOverrideTurn && saveFormTurnId === entry.id && (
                  <form className="pensieve-save-view-row" onSubmit={(e) => void handleConfirmSave(e)}>
                    <input
                      type="text"
                      className="pensieve-steer-input"
                      aria-label="New saved view name"
                      placeholder="Name this view"
                      value={saveName}
                      disabled={savingView}
                      onChange={(e) => setSaveName(e.target.value)}
                    />
                    <button type="submit" className="pensieve-btn pensieve-btn--active" disabled={savingView || !saveName.trim()}>
                      {savingView ? 'Saving...' : 'Save'}
                    </button>
                    <button type="button" className="pensieve-btn" onClick={() => setSaveFormTurnId(null)}>
                      Cancel
                    </button>
                  </form>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
