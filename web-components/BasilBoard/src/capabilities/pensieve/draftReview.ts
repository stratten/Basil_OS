import type { EntityReplyContext, EntityReplyMode } from './graphEntityReplyApi';
import type { ReplyDraft } from './replyDrafts';

/** What each kind of reply does when it goes out, in the words the review panel uses. A decision is held back and released with the user's other decisions on the same task, so items under one task reach the agent as a single message. */
const DECISION_DELIVERY = 'Decision, sent to the agent together with your other decisions on this task';

const PLAIN_DELIVERY: Record<Exclude<EntityReplyMode, 'decision'>, string> = {
  note: 'Note to the running agent, read before its next step',
  answer: 'Reply that answers the question this task is waiting on',
  follow_up: 'Starts a follow-up on the finished work',
  paused: 'Replaces the paused run with a follow-up that carries its work forward',
  submitted: 'Note about an item whose decision is already with the agent',
};

export interface DraftReviewRow {
  entityId: string;
  name: string;
  rootTaskId: string;
  isDecision: boolean;
  /** One line saying what delivery this draft will get. */
  delivery: string;
  /** The question being answered, for a decision. */
  prompt: string | null;
  /** The options that will be sent, for a decision. */
  chosen: string[];
  /** True when nothing was touched, so the assistant's suggested option is what goes out. */
  chosenIsSuggestion: boolean;
  /** The words that will be sent. */
  text: string;
  /** The answer was already staged on the item and is only waiting to be released. */
  staged: boolean;
  /** Why this draft would stay a draft instead of going out, or null when it is ready. */
  problem: string | null;
}

/** Works out what sending one draft would do, from the draft and the item's current reply context, using the same rules `sendReplyDrafts` applies. */
export function describeDraft(entityId: string, draft: ReplyDraft, context: EntityReplyContext): DraftReviewRow {
  const text = draft.text.trim();
  const base = { entityId, name: context.display_name, rootTaskId: context.root_task_id, text, staged: draft.staged };

  if (context.mode === 'decision') {
    const proposal = context.item?.proposal ?? null;
    if (!proposal) {
      return { ...base, isDecision: true, delivery: DECISION_DELIVERY, prompt: null, chosen: [], chosenIsSuggestion: false, problem: 'This item has no open question any more.' };
    }
    const chosenIsSuggestion = draft.selected === null && !draft.staged;
    const chosen = draft.selected ?? proposal.suggested?.selected ?? [];
    const problem =
      chosen.length === 0 && text.length === 0
        ? 'Choose an answer or write one first. It stays a draft.'
        : text.length > context.max_chars
          ? `Longer than the ${context.max_chars} characters the agent can take. Shorten it.`
          : null;
    return { ...base, isDecision: true, delivery: DECISION_DELIVERY, prompt: proposal.prompt, chosen, chosenIsSuggestion, problem };
  }

  const problem =
    text.length === 0
      ? 'There is nothing written to send. It stays a draft.'
      : text.length > context.max_chars
        ? `Longer than the ${context.max_chars} characters the agent can take. Shorten it.`
        : null;
  return { ...base, isDecision: false, delivery: PLAIN_DELIVERY[context.mode], prompt: null, chosen: [], chosenIsSuggestion: false, problem };
}

export interface DraftReviewGroup {
  rootTaskId: string;
  rows: DraftReviewRow[];
}

/** Groups rows by the task they belong to, in the order the tasks first appear, because everything for one task is delivered in one message. */
export function groupDraftRows(rows: readonly DraftReviewRow[]): DraftReviewGroup[] {
  const groups = new Map<string, DraftReviewGroup>();
  for (const row of rows) {
    const existing = groups.get(row.rootTaskId);
    if (existing) existing.rows.push(row);
    else groups.set(row.rootTaskId, { rootTaskId: row.rootTaskId, rows: [row] });
  }
  return [...groups.values()];
}
