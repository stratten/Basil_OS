import { useCallback, useState, type ReactNode } from 'react';
import type { GraphViewNode } from '../pensieveApi';
import ReplyDraftsReviewDialog, { type ReplyDraftLabel } from '../ReplyDraftsReviewDialog';
import { useReplyDraftIds } from '../replyDrafts';
import { useSendReplyDrafts } from '../sendReplyDrafts';

/** Reply and decision drafts across every item, the review dialog that shows exactly what would go out, and the send itself. `dialog` is null until the user asks to send. */
export function useDraftSending(nodes: readonly GraphViewNode[], onEditDraft: (entityId: string) => void) {
  const draftIds = useReplyDraftIds();
  const { send, sending, message, dismiss } = useSendReplyDrafts();
  const [reviewing, setReviewing] = useState(false);

  const labelFor = useCallback(
    (entityId: string): ReplyDraftLabel => {
      const node = nodes.find((candidate) => candidate.id === entityId);
      return { name: node?.display_name ?? 'Item', taskTitle: node?.owner_task_title ?? node?.display_name ?? null };
    },
    [nodes],
  );

  const dialog: ReactNode = reviewing ? (
    <ReplyDraftsReviewDialog
      labelFor={labelFor}
      onSend={() => send(draftIds)}
      onClose={() => setReviewing(false)}
      onEdit={onEditDraft}
    />
  ) : null;

  return { draftIds, sending, message, dismiss, requestSend: () => setReviewing(true), dialog };
}
