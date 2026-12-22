import type { ChecklistAnswer, ChecklistItem, ChecklistProposal } from '../../services/checklistApi';

/** The longest free-text answer the backend stores. It matches the backend limit, so typed text is never silently cut. */
export const DECISION_TEXT_MAX_CHARS = 4000;

/**
 * Where a proposal stands for the reader:
 * - undecided: no answer yet
 * - staged: an answer is saved and waits to be submitted
 * - submitted: the answer has been handed to Basil
 * - replaced: Basil replaced the proposal after the reader staged an answer, so the answer no longer applies
 * - closed: the item is done or dropped, so there is nothing left to decide
 */
export type DecisionState = 'undecided' | 'staged' | 'submitted' | 'replaced' | 'closed';

export interface DecisionItem extends ChecklistItem {
  proposal: ChecklistProposal;
}

export function hasProposal(item: ChecklistItem): item is DecisionItem {
  return Boolean(item.proposal) && !item.archived_at;
}

export function decisionState(item: DecisionItem): DecisionState {
  if (item.status === 'done' || item.status === 'dropped') return 'closed';
  const { decision, proposal } = item;
  if (!decision) return 'undecided';
  if (decision.proposal_revision !== proposal.revision) return 'replaced';
  return decision.state;
}

/** True while the reader still owes an answer or a submit for this item. */
export function isDecisionOpen(state: DecisionState): boolean {
  return state === 'undecided' || state === 'staged' || state === 'replaced';
}

const STATE_RANK: Record<DecisionState, number> = { undecided: 0, replaced: 0, staged: 1, submitted: 2, closed: 3 };

/** Items with a proposal in reading order: what needs an answer first, then staged, then skipped ones, then sent, then closed, and the list's own order breaks ties. */
export function sortDecisionItems(items: readonly ChecklistItem[], skipped: ReadonlySet<string>): DecisionItem[] {
  const rank = (item: DecisionItem) => {
    const state = decisionState(item);
    return state === 'undecided' && skipped.has(item.id) ? 1.5 : STATE_RANK[state];
  };
  return items
    .filter(hasProposal)
    .sort((left, right) => rank(left) - rank(right) || left.sort_order - right.sort_order || left.created_at.localeCompare(right.created_at));
}

/** True once the reader has nothing left to do for a decision: it was sent to Basil, or the item is done or dismissed. */
export function isHandledState(state: DecisionState): boolean {
  return state === 'submitted' || state === 'closed';
}

export interface SplitDecisions {
  /** What still needs the reader, in reading order. */
  active: DecisionItem[];
  /** What is sent, done or dismissed, the most recently touched first, so what just happened is at the top. */
  handled: DecisionItem[];
}

/** Separates the decisions the reader still owes something for from the ones that are finished, which pile up over a long task. */
export function splitDecisions(items: readonly ChecklistItem[], skipped: ReadonlySet<string>): SplitDecisions {
  const sorted = sortDecisionItems(items, skipped);
  return {
    active: sorted.filter(item => !isHandledState(decisionState(item))),
    handled: sorted.filter(item => isHandledState(decisionState(item))).sort((left, right) => right.updated_at.localeCompare(left.updated_at)),
  };
}

/** The handled decisions in a few words, such as "9 sent, 2 done, 1 dismissed", leaving out any kind with none. */
export function handledSummary(handled: readonly DecisionItem[]): string {
  const sent = handled.filter(item => decisionState(item) === 'submitted').length;
  const dismissed = handled.filter(item => decisionState(item) === 'closed' && item.status === 'dropped').length;
  const done = handled.length - sent - dismissed;
  return [sent && `${sent} sent`, done && `${done} done`, dismissed && `${dismissed} dismissed`].filter(Boolean).join(', ');
}

export function stagedDecisionIds(items: readonly DecisionItem[]): string[] {
  return items.filter(item => decisionState(item) === 'staged').map(item => item.id);
}

export function openDecisionCount(items: readonly ChecklistItem[]): number {
  return items.filter(hasProposal).filter(item => isDecisionOpen(decisionState(item))).length;
}

export function emptyAnswer(): ChecklistAnswer {
  return { selected: [], text: '' };
}

/** The answer a card starts from: the staged one while it still applies, otherwise nothing. Basil's suggestion is offered separately and never pre-selected. */
export function initialAnswer(item: DecisionItem): ChecklistAnswer {
  if (decisionState(item) === 'staged' || decisionState(item) === 'submitted') return item.decision?.answer ?? emptyAnswer();
  return emptyAnswer();
}

export function hasSuggestion(proposal: ChecklistProposal): boolean {
  return proposal.suggested.selected.length > 0 || proposal.suggested.text.trim().length > 0;
}

/**
 * True while Basil's suggestion is still the live offer: the card is empty, or holds only part of what Basil suggested. Picking anything else, or typing a different answer, ends the offer, so the card stops marking the suggestion. Accepting the whole suggestion leaves it live, so the marked option shows as chosen.
 */
export function isSuggestionLive(proposal: ChecklistProposal, answer: ChecklistAnswer): boolean {
  if (!hasSuggestion(proposal)) return false;
  const suggestedText = proposal.suggested.text.trim();
  const typed = answer.text.trim();
  if (typed && typed !== suggestedText) return false;
  return answer.selected.every(option => proposal.suggested.selected.includes(option));
}

/** True when the answer can be sent for this proposal. Every proposal accepts typed text, so an option proposal is answered by a choice, by text, or by both. */
export function isAnswerComplete(_proposal: ChecklistProposal, answer: ChecklistAnswer): boolean {
  return answer.selected.length > 0 || answer.text.trim().length > 0;
}

/** The longest option label that still sits beside another on one line. */
const INLINE_OPTION_LABEL_LIMIT = 24;

/** True when every option is a short label, such as Yes and No, so the options can sit side by side instead of each taking a full row. */
export function optionsFitOnOneLine(options: readonly string[]): boolean {
  return options.length > 0 && options.every(option => option.length <= INLINE_OPTION_LABEL_LIMIT);
}

/** The answer as one line for a summary: the chosen options, then any text. */
export function answerLine(answer: ChecklistAnswer): string {
  const parts = [...answer.selected];
  if (answer.text.trim()) parts.push(answer.text.trim());
  return parts.join('; ') || 'No answer';
}

/** Chooses or clears one option, honoring single versus multiple choice. */
export function toggleOption(proposal: ChecklistProposal, answer: ChecklistAnswer, option: string): ChecklistAnswer {
  const chosen = answer.selected.includes(option);
  if (proposal.input_type === 'yes_no' || !proposal.allow_multiple) return { ...answer, selected: chosen ? [] : [option] };
  return { ...answer, selected: chosen ? answer.selected.filter(value => value !== option) : [...answer.selected, option] };
}

export function decisionOptions(proposal: ChecklistProposal): string[] {
  return proposal.input_type === 'yes_no' ? ['Yes', 'No'] : proposal.options;
}

const SKIP_REASON: Record<string, string> = {
  not_found: 'no longer exists',
  closed: 'is already finished',
  no_proposal: 'has no proposal',
  not_staged: 'has no staged answer',
  already_submitted: 'was already sent',
  replaced: 'was replaced by Basil, so it needs a new answer',
  over_budget: 'is waiting for the next send',
  too_large: "is too long for this run's model to take, even on its own. Shorten the answer, or choose a model with a larger context window",
};

export function skipReasonText(reason: string): string {
  return SKIP_REASON[reason] ?? 'could not be sent';
}

/** Every decision still open (unanswered, staged or replaced), in the checklist's own order and not regrouped by state, so the card shown in one-at-a-time view does not jump when an answer is staged. */
export function openSequence(items: readonly ChecklistItem[]): DecisionItem[] {
  return items
    .filter(hasProposal)
    .filter(item => isDecisionOpen(decisionState(item)))
    .sort((left, right) => left.sort_order - right.sort_order || left.created_at.localeCompare(right.created_at));
}

function needsAnswer(item: DecisionItem, skipped: ReadonlySet<string>): boolean {
  const state = decisionState(item);
  return (state === 'undecided' || state === 'replaced') && !skipped.has(item.id);
}

/** The card to show in one-at-a-time view: the one the reader is on if it is still open, otherwise the first that needs an answer, otherwise the first open one. */
export function currentDecision(sequence: readonly DecisionItem[], focusedId: string | null, skipped: ReadonlySet<string>): DecisionItem | undefined {
  return sequence.find(item => item.id === focusedId) ?? sequence.find(item => needsAnswer(item, skipped)) ?? sequence[0];
}

/** The id of the next card after `fromId` that still needs an answer, wrapping to the start, or null when every other card has been answered or skipped. */
export function nextNeedingAnswer(sequence: readonly DecisionItem[], fromId: string, skipped: ReadonlySet<string>): string | null {
  const start = sequence.findIndex(item => item.id === fromId);
  for (let step = 1; step <= sequence.length; step += 1) {
    const candidate = sequence[(start + step + sequence.length) % sequence.length];
    if (candidate && candidate.id !== fromId && needsAnswer(candidate, skipped)) return candidate.id;
  }
  return null;
}

/** True when every open decision already has a staged answer, so the only thing left for the reader is to send them. */
export function allOpenStaged(sequence: readonly DecisionItem[]): boolean {
  return sequence.length > 0 && sequence.every(item => decisionState(item) === 'staged');
}

/** True when one-at-a-time view shows the list of staged answers in place of a card: everything open is staged, and the reader is not looking at one of the cards. */
export function isReviewingStaged(sequence: readonly DecisionItem[], focusedId: string | null): boolean {
  return allOpenStaged(sequence) && !sequence.some(item => item.id === focusedId);
}

/** True when every open decision other than `itemId` has a staged answer. */
export function othersAllStaged(sequence: readonly DecisionItem[], itemId: string): boolean {
  return sequence.every(item => item.id === itemId || decisionState(item) === 'staged');
}
