import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import HomeMarkdown from '../../home/HomeMarkdown';
import {
  EntityReplyApiError,
  fetchEntityReplyContext,
  sendEntityReply,
  stageEntityReply,
  takeBackEntityReply,
  unstageEntityReply,
  type EntityReplyContext,
  type EntityReplyDelivery,
  type EntityReplyMode,
  type EntityReplyProposal,
  type EntityReplyResult,
} from './graphEntityReplyApi';
import { clearReplyDraft, setReplyDraft, useReplyDraft } from './replyDrafts';
import './graph-entity-reply.css';

export interface GraphEntityReplyPanelProps {
  entityId: string;
  /** Words to start the reply with, such as a draft the assistant wrote for the user to review. */
  initialDraft?: string;
  /** Smaller type and spacing for the right-click menu and the triage dock. */
  compact?: boolean;
  onSent?: (result: EntityReplyResult) => void;
  /** Called after the user keeps a decision as a staged draft on the item instead of sending it. */
  onStaged?: () => void;
  /** Leaves out the "Draft kept until you send it." line, for a host such as triage that already says the draft is kept. */
  hideKeptNotice?: boolean;
}

const MODE_HINTS: Record<EntityReplyMode, string> = {
  note: 'This agent is working. Your note reaches it before its next step.',
  answer: 'This agent is waiting on you. Your reply answers its question and it carries on.',
  follow_up: 'This work has finished. Your reply starts a follow-up.',
  paused: 'This run is paused. Your reply replaces it with a follow-up that carries its work forward.',
  decision: 'The agent asked for your decision.',
  submitted: 'Your decision is with the agent. It will update this item when it has acted on it. You can still write to it about this item.',
};

const TAKE_BACK_HINT = 'Your decision was sent, but no run is going to read it. Take it back to change it, or write to the agent about this item.';
const ANSWERED_HINT = 'The agent has acted on your decision. Write to it if the item needs more.';

function hintFor(context: EntityReplyContext): string {
  if (context.decision_state === 'answered') return ANSWERED_HINT;
  if (context.mode === 'submitted' && context.can_take_back) return TAKE_BACK_HINT;
  return MODE_HINTS[context.mode];
}

const SENT_MESSAGES: Record<EntityReplyDelivery, string> = {
  note: 'Note queued for the running agent.',
  answer: 'Answer sent. The agent is picking it up.',
  follow_up: 'Follow-up started.',
};

function yesNoOptions(proposal: EntityReplyProposal): string[] {
  return proposal.input_type === 'yes_no' ? ['Yes', 'No'] : proposal.options;
}

export default function GraphEntityReplyPanel({ entityId, initialDraft = '', compact = false, onSent, onStaged, hideKeptNotice = false }: GraphEntityReplyPanelProps) {
  const [context, setContext] = useState<EntityReplyContext | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const stored = useReplyDraft(entityId);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sentMessage, setSentMessage] = useState<string | null>(null);

  useEffect(() => {
    let canceled = false;
    setContext(null);
    setLoadError(null);
    setSentMessage(null);
    setSendError(null);
    fetchEntityReplyContext(entityId)
      .then((loaded) => {
        if (!canceled) setContext(loaded);
      })
      .catch((error: unknown) => {
        if (!canceled) setLoadError(error instanceof Error ? error.message : 'Could not load this item.');
      });
    return () => {
      canceled = true;
    };
  }, [entityId]);

  if (loadError) return <p className="graph-entity-reply__status graph-entity-reply__status--error" role="alert">{loadError}</p>;
  if (!context) return <p className="graph-entity-reply__status" role="status">Loading...</p>;

  const proposal = context.mode === 'decision' ? context.item?.proposal ?? null : null;
  const options = proposal ? yesNoOptions(proposal) : [];
  const stagedAnswer = context.decision_state === 'staged' ? context.item?.decision?.answer ?? null : null;
  // What is shown comes from the kept draft first, then from an answer already staged on the item, then from the assistant's suggestion.
  const text = stored?.text ?? stagedAnswer?.text ?? initialDraft;
  const chosen = stored?.selected ?? stagedAnswer?.selected ?? proposal?.suggested?.selected ?? [];
  const isStaged = context.decision_state === 'staged' && (stored === undefined || stored.staged);
  const tooLong = text.length > context.max_chars;
  const hasAnswer = proposal
    ? chosen.length > 0 || text.trim().length > 0
    : text.trim().length > 0;
  const canSend = !sending && !tooLong && hasAnswer && !sentMessage;
  const canStage = Boolean(proposal) && canSend;

  const keepDraft = (nextText: string, nextSelected: string[] | null) => {
    // Remember an unselected suggestion, otherwise it would come back as soon as the draft is empty.
    const cleared = (proposal?.suggested?.selected?.length ?? 0) > 0 && nextSelected !== null && nextSelected.length === 0;
    setReplyDraft(entityId, { text: nextText, selected: nextSelected, staged: false, ...(cleared ? { cleared: true } : {}) });
  };

  const toggleOption = (option: string) => {
    if (!proposal) return;
    const base = chosen;
    const next = !proposal.allow_multiple
      ? (base.includes(option) ? [] : [option])
      : (base.includes(option) ? base.filter((entry) => entry !== option) : [...base, option]);
    keepDraft(text, next);
  };

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setSendError(null);
    try {
      const result = proposal
        ? await sendEntityReply(entityId, {
            answer: { selected: chosen, text: text.trim() },
            proposalRevision: proposal.revision,
          })
        : await sendEntityReply(entityId, { text: text.trim() });
      clearReplyDraft(entityId);
      setSentMessage(result.decision ? 'Decision sent to the agent.' : SENT_MESSAGES[result.delivery]);
      onSent?.(result);
    } catch (error: unknown) {
      setSendError(error instanceof EntityReplyApiError || error instanceof Error ? error.message : 'Could not send your reply.');
    } finally {
      setSending(false);
    }
  };

  const stage = async () => {
    if (!canStage || !proposal) return;
    setSending(true);
    setSendError(null);
    try {
      await stageEntityReply(entityId, { answer: { selected: chosen, text: text.trim() }, proposalRevision: proposal.revision });
      setReplyDraft(entityId, { text, selected: chosen, staged: true });
      setContext({ ...context, decision_state: 'staged' });
      onStaged?.();
    } catch (error: unknown) {
      setSendError(error instanceof EntityReplyApiError || error instanceof Error ? error.message : 'Could not stage your answer.');
    } finally {
      setSending(false);
    }
  };

  const unstage = async () => {
    setSending(true);
    setSendError(null);
    try {
      await unstageEntityReply(entityId);
      setReplyDraft(entityId, { text, selected: chosen, staged: false });
      setContext({ ...context, decision_state: 'pending' });
    } catch (error: unknown) {
      setSendError(error instanceof EntityReplyApiError || error instanceof Error ? error.message : 'Could not take your staged answer back.');
    } finally {
      setSending(false);
    }
  };

  const takeBack = async () => {
    setSending(true);
    setSendError(null);
    try {
      await takeBackEntityReply(entityId);
      setContext(await fetchEntityReplyContext(entityId));
    } catch (error: unknown) {
      setSendError(error instanceof EntityReplyApiError || error instanceof Error ? error.message : 'Could not take your decision back.');
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void send();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <form className={`graph-entity-reply${compact ? ' graph-entity-reply--compact' : ''}`} onSubmit={handleSubmit} aria-label={`Reply form for ${context.display_name}`}>
      <p className="graph-entity-reply__hint">{hintFor(context)}</p>

      {proposal && (
        <div className="graph-entity-reply__question">
          <p className="graph-entity-reply__prompt">{proposal.prompt}</p>
          {proposal.details_markdown && (
            <div className="graph-entity-reply__details" role="region" aria-label="Details" tabIndex={0}>
              <HomeMarkdown content={proposal.details_markdown} variant="task" />
            </div>
          )}
          {options.length > 0 && (
            <div
              className="graph-entity-reply__options"
              role={proposal.allow_multiple ? 'group' : 'radiogroup'}
              aria-label="Answer options"
            >
              {options.map((option) => (
                <label key={option} className={`graph-entity-reply__option${chosen.includes(option) ? ' is-selected' : ''}`}>
                  <input
                    type={proposal.allow_multiple ? 'checkbox' : 'radio'}
                    name={`reply-${entityId}`}
                    checked={chosen.includes(option)}
                    disabled={sending || Boolean(sentMessage)}
                    // A radio does not report a change when its checked option is clicked again, so the toggle is on click, which lets a chosen option be unselected like the decision cards do.
                    onClick={() => toggleOption(option)}
                    onChange={() => undefined}
                  />
                  <span>{option}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="rich-text-composer graph-entity-reply__composer">
        <div className="rich-text-composer-editor-shell">
          <textarea
            rows={compact ? 2 : 3}
            className="rich-text-composer-editor graph-entity-reply__textarea"
            aria-label={proposal ? 'In your own words (optional)' : `Reply to ${context.display_name}`}
            placeholder={proposal ? 'In your own words (optional)' : 'Write a reply...'}
            value={text}
            disabled={sending || Boolean(sentMessage)}
            onChange={(event) => keepDraft(event.target.value, stored?.selected ?? null)}
            onKeyDown={handleKeyDown}
          />
        </div>
        <div className="graph-entity-reply__actions">
          {tooLong && (
            <span className="graph-entity-reply__status graph-entity-reply__status--error" role="alert">
              {text.length} of {context.max_chars} characters. Shorten it to send.
            </span>
          )}
          {isStaged && !sentMessage && (
            <span className="graph-entity-reply__staged" role="status">Staged. It goes out with your other decisions.</span>
          )}
          {!hideKeptNotice && !proposal && stored && !sentMessage && (
            <span className="graph-entity-reply__kept" role="status">Draft kept until you send it.</span>
          )}
          {isStaged && !sentMessage && (
            <button type="button" className="pensieve-btn" disabled={sending} onClick={() => void unstage()}>
              Unstage
            </button>
          )}
          {proposal && !sentMessage && (
            <button type="button" className="pensieve-btn" disabled={!canStage} onClick={() => void stage()}>
              {isStaged ? 'Update staged' : 'Stage'}
            </button>
          )}
          {context.mode === 'submitted' && context.can_take_back && !sentMessage && (
            <button type="button" className="pensieve-btn" disabled={sending} onClick={() => void takeBack()}>
              Take back decision
            </button>
          )}
          <button type="submit" className="pensieve-btn pensieve-btn--active" disabled={!canSend}>
            {sending ? 'Working...' : proposal ? 'Send now' : 'Send reply'}
          </button>
        </div>
      </div>

      {sendError && <p className="graph-entity-reply__status graph-entity-reply__status--error" role="alert">{sendError}</p>}
      {sentMessage && <p className="graph-entity-reply__status graph-entity-reply__status--sent" role="status">{sentMessage}</p>}
    </form>
  );
}
