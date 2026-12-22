import { useCallback, useState } from 'react';
import {
  EntityReplyApiError,
  fetchEntityReplyContext,
  sendPlainReplies,
  sendStagedReplies,
  stageEntityReply,
} from './graphEntityReplyApi';
import { clearReplyDraft, getReplyDraft, setReplyDraft } from './replyDrafts';

const STAGED_BATCH_SIZE = 200;

const SKIP_REASONS: Record<string, string> = {
  not_staged: 'Its answer was no longer staged.',
  over_budget: 'It did not fit in the same message. It stays staged for the next send.',
  too_large: 'It is longer than this agent can take. Shorten it and send it again.',
};

const PLAIN_SKIP_REASONS: Record<string, string> = {
  over_budget: 'It did not fit in the same message. It stays a draft for the next send.',
  too_large: 'It is longer than this agent can take. Shorten it and send it again.',
};

export interface ReplyDraftSendFailure {
  entityId: string;
  reason: string;
}

export interface ReplyDraftSendSummary {
  /** Items whose words or decisions went out. */
  sent: number;
  /** Items left as drafts, each with why. */
  failed: ReplyDraftSendFailure[];
}

function reasonFor(error: unknown, fallback: string): string {
  return error instanceof EntityReplyApiError || error instanceof Error ? error.message : fallback;
}

/**
 * Sends everything the user has drafted. Decisions on checklist items are staged on the item, then released together so that items under one task reach the agent in a single message. Plain replies, meaning notes and words about items with no question, are also grouped by task and go out together, so many replies to one finished task start one follow-up. Anything that cannot be sent stays a draft and is reported.
 */
export async function sendReplyDrafts(entityIds: readonly string[]): Promise<ReplyDraftSendSummary> {
  const failed: ReplyDraftSendFailure[] = [];
  const decisionIds: string[] = [];
  const plainReplies: Array<{ entityId: string; text: string }> = [];
  let sent = 0;

  for (const entityId of entityIds) {
    const draft = getReplyDraft(entityId);
    if (!draft) continue;
    try {
      const context = await fetchEntityReplyContext(entityId);
      if (context.mode === 'decision') {
        const proposal = context.item?.proposal ?? null;
        if (!proposal) throw new EntityReplyApiError(409, 'This item has no open question any more.');
        if (!draft.staged) {
          const selected = draft.selected ?? proposal.suggested?.selected ?? [];
          if (selected.length === 0 && draft.text.trim().length === 0) {
            failed.push({ entityId, reason: 'Choose an answer or write one first.' });
            continue;
          }
          await stageEntityReply(entityId, { answer: { selected, text: draft.text.trim() }, proposalRevision: proposal.revision });
          setReplyDraft(entityId, { ...draft, staged: true });
        }
        decisionIds.push(entityId);
      } else {
        // Every other state accepts words: a note to a working run, an answer, or a follow-up that replaces a paused or finished turn, including an item whose decision is already with the agent.
        if (draft.text.trim().length === 0) {
          failed.push({ entityId, reason: 'There is nothing written to send.' });
          continue;
        }
        plainReplies.push({ entityId, text: draft.text.trim() });
      }
    } catch (error: unknown) {
      if (error instanceof EntityReplyApiError && error.status === 404) clearReplyDraft(entityId);
      failed.push({ entityId, reason: reasonFor(error, 'Could not send this one.') });
    }
  }

  for (let start = 0; start < decisionIds.length; start += STAGED_BATCH_SIZE) {
    const batch = decisionIds.slice(start, start + STAGED_BATCH_SIZE);
    try {
      const result = await sendStagedReplies(batch);
      for (const group of result.sent) {
        for (const entityId of group.sent_entity_ids) {
          clearReplyDraft(entityId);
          sent += 1;
        }
      }
      for (const skipped of result.skipped) {
        failed.push({ entityId: skipped.entity_id, reason: SKIP_REASONS[skipped.reason] ?? skipped.reason });
      }
    } catch (error: unknown) {
      for (const entityId of batch) failed.push({ entityId, reason: reasonFor(error, 'Could not send the staged decisions.') });
    }
  }

  for (let start = 0; start < plainReplies.length; start += STAGED_BATCH_SIZE) {
    const batch = plainReplies.slice(start, start + STAGED_BATCH_SIZE);
    try {
      const result = await sendPlainReplies(batch);
      for (const group of result.sent) {
        for (const entityId of group.sent_entity_ids) {
          clearReplyDraft(entityId);
          sent += 1;
        }
      }
      for (const skipped of result.skipped) {
        failed.push({ entityId: skipped.entity_id, reason: PLAIN_SKIP_REASONS[skipped.reason] ?? skipped.reason });
      }
    } catch (error: unknown) {
      for (const reply of batch) failed.push({ entityId: reply.entityId, reason: reasonFor(error, 'Could not send these replies.') });
    }
  }

  return { sent, failed };
}

export function describeDraftSend(summary: ReplyDraftSendSummary): string {
  const sentText = summary.sent > 0 ? `Sent ${summary.sent}.` : '';
  if (summary.failed.length === 0) return sentText || 'Nothing to send.';
  const first = summary.failed[0].reason;
  const more = summary.failed.length > 1 ? ` (${summary.failed.length} items stayed as drafts.)` : ' (It stayed a draft.)';
  return `${sentText} ${first}${more}`.trim();
}

export function useSendReplyDrafts() {
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);

  const send = useCallback(async (entityIds: readonly string[]) => {
    setSending(true);
    setMessage(null);
    try {
      const summary = await sendReplyDrafts(entityIds);
      setMessage({ text: describeDraftSend(summary), isError: summary.failed.length > 0 });
      return summary;
    } finally {
      setSending(false);
    }
  }, []);

  const dismiss = useCallback(() => setMessage(null), []);
  return { send, sending, message, dismiss };
}
