import { useEffect, useMemo, useRef, useState } from 'react';
import { BasilModalDialog } from '@shared/dialogs/BasilModalDialog';
import '@shared/dialogs/basil-modal-dialog.css';
import { describeDraft, groupDraftRows, type DraftReviewRow } from './draftReview';
import { EntityReplyApiError, fetchEntityReplyContext, type EntityReplyContext } from './graphEntityReplyApi';
import { clearReplyDraft, getReplyDraft, useReplyDraftIds } from './replyDrafts';
import './reply-drafts-review.css';

type LoadedContext = { status: 'ok'; context: EntityReplyContext } | { status: 'error'; message: string };

export interface ReplyDraftLabel {
  /** Shown when the item's own name cannot be loaded. */
  name: string;
  /** The task the item belongs to, used to title each group. */
  taskTitle: string | null;
}

export interface ReplyDraftsReviewDialogProps {
  labelFor: (entityId: string) => ReplyDraftLabel;
  /** Sends every draft and resolves when the send has finished. The dialog closes afterwards. */
  onSend: () => Promise<unknown>;
  onClose: () => void;
  /** Opens the item so its draft can be changed there. The dialog closes first. */
  onEdit?: (entityId: string) => void;
}

function describeLoadError(error: unknown): string {
  if (error instanceof EntityReplyApiError && error.status === 404) return 'This item no longer exists. Its draft is dropped when you send.';
  return error instanceof Error ? error.message : 'Could not load this item.';
}

/** Shows exactly what "Send drafts" would send: each draft with its answer and words, what delivery it gets, grouped by task because a task's items go out in one message. Nothing is sent until the user confirms here. */
export default function ReplyDraftsReviewDialog({ labelFor, onSend, onClose, onEdit }: ReplyDraftsReviewDialogProps) {
  const entityIds = useReplyDraftIds();
  const [loaded, setLoaded] = useState<Readonly<Record<string, LoadedContext>>>({});
  const [sending, setSending] = useState(false);
  const requested = useRef(new Set<string>());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Each item's context is asked for once; a draft added or removed while the dialog is open only changes which ones are asked for.
  useEffect(() => {
    for (const entityId of entityIds) {
      if (requested.current.has(entityId)) continue;
      requested.current.add(entityId);
      fetchEntityReplyContext(entityId).then(
        (context) => {
          if (mounted.current) setLoaded((current) => ({ ...current, [entityId]: { status: 'ok', context } }));
        },
        (error: unknown) => {
          if (mounted.current) setLoaded((current) => ({ ...current, [entityId]: { status: 'error', message: describeLoadError(error) } }));
        },
      );
    }
  }, [entityIds]);

  const rows = useMemo(() => {
    const described: DraftReviewRow[] = [];
    for (const entityId of entityIds) {
      const entry = loaded[entityId];
      const draft = getReplyDraft(entityId);
      if (!draft || entry?.status !== 'ok') continue;
      described.push(describeDraft(entityId, draft, entry.context));
    }
    return described;
  }, [entityIds, loaded]);

  const groups = useMemo(() => groupDraftRows(rows), [rows]);
  const waitingToLoad = entityIds.filter((entityId) => !loaded[entityId]).length;
  const failedToLoad = entityIds.filter((entityId) => loaded[entityId]?.status === 'error');
  const staying = rows.filter((row) => row.problem).length + failedToLoad.length;

  const send = async () => {
    setSending(true);
    try {
      await onSend();
    } finally {
      setSending(false);
      onClose();
    }
  };

  return (
    <BasilModalDialog title="Review drafts before sending" size="wide" dialogClassName="reply-drafts-review" onClose={onClose} dismissible={!sending} testId="reply-drafts-review">
      {entityIds.length === 0 ? (
        <p className="reply-drafts-review__empty">There are no drafts to send.</p>
      ) : (
        <>
          <p className="reply-drafts-review__summary" role="status">
            {entityIds.length === 1 ? '1 draft' : `${entityIds.length} drafts`}
            {groups.length > 0 ? ` across ${groups.length === 1 ? '1 task' : `${groups.length} tasks`}.` : '.'}
            {waitingToLoad > 0 ? ` Loading ${waitingToLoad} more...` : ''}
            {staying > 0 ? ` ${staying === 1 ? '1 will' : `${staying} will`} stay as a draft.` : ''}
          </p>

          <div className="reply-drafts-review__groups">
            {groups.map((group) => {
              const decisionCount = group.rows.filter((row) => row.isDecision && !row.problem).length;
              const title = labelFor(group.rows[0].entityId).taskTitle ?? 'Task';
              return (
                <section key={group.rootTaskId} className="reply-drafts-review__group" aria-label={`Drafts for ${title}`}>
                  <h4 className="reply-drafts-review__task">{title}</h4>
                  {decisionCount > 1 && <p className="reply-drafts-review__note">{decisionCount} decisions go to this task's agent as one message.</p>}
                  <ul className="reply-drafts-review__rows">
                    {group.rows.map((row) => (
                      <li key={row.entityId} className={`reply-drafts-review__row${row.problem ? ' has-problem' : ''}`}>
                        <div className="reply-drafts-review__row-head">
                          <span className="reply-drafts-review__name">{row.name}</span>
                          <span className="reply-drafts-review__actions">
                            {onEdit && (
                              <button type="button" className="basil-modal-button basil-modal-button--quiet" disabled={sending} onClick={() => { onClose(); onEdit(row.entityId); }}>
                                Edit
                              </button>
                            )}
                            <button type="button" className="basil-modal-button basil-modal-button--quiet" disabled={sending} aria-label={`Remove draft for ${row.name}`} onClick={() => clearReplyDraft(row.entityId)}>
                              Remove
                            </button>
                          </span>
                        </div>
                        <p className="reply-drafts-review__delivery">{row.delivery}</p>
                        {row.prompt && <p className="reply-drafts-review__prompt">{row.prompt}</p>}
                        {row.isDecision && row.chosen.length > 0 && (
                          <p className="reply-drafts-review__answer">
                            <span className="reply-drafts-review__label">Answer</span> {row.chosen.join(', ')}
                            {row.chosenIsSuggestion ? ' (the assistant\'s suggestion, not yet touched by you)' : ''}
                            {row.staged ? ' (already staged)' : ''}
                          </p>
                        )}
                        {row.text && (
                          <p className="reply-drafts-review__words">
                            <span className="reply-drafts-review__label">{row.isDecision ? 'In your words' : 'Message'}</span> {row.text}
                          </p>
                        )}
                        {row.problem && <p className="reply-drafts-review__problem" role="alert">{row.problem}</p>}
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
            {failedToLoad.map((entityId) => {
              const entry = loaded[entityId];
              return (
                <p key={entityId} className="reply-drafts-review__problem" role="alert">
                  {labelFor(entityId).name}: {entry?.status === 'error' ? entry.message : ''}
                </p>
              );
            })}
          </div>
        </>
      )}

      <div className="basil-modal-actions">
        <button type="button" className="basil-modal-button basil-modal-button--quiet" disabled={sending} onClick={onClose}>
          Close
        </button>
        <button type="button" className="basil-modal-button" disabled={sending || entityIds.length === 0 || waitingToLoad > 0} onClick={() => void send()}>
          {sending ? 'Sending...' : `Send all (${entityIds.length})`}
        </button>
      </div>
    </BasilModalDialog>
  );
}
