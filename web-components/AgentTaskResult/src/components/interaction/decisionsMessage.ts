/**
 * Basil composes one message for the decisions a user submits (agent_checklist_decision_messages.py) and the agent reads it as plain text. The transcript reads the same text back so the decisions appear as cards, one per decision with the question, the choice made and the user's own words, instead of as one block of prose. The labels below must match the backend's.
 */

/** How every message of decisions begins. A transcript entry that does not begin this way is an ordinary note. */
export const DECISIONS_MESSAGE_START = 'These are my decisions on the proposals you attached to checklist items.';

export interface SubmittedDecision {
  itemId: string;
  title: string;
  question: string;
  /** The options chosen, in the order they were listed. */
  selected: string[];
  /** What the user typed themselves, in the Other box or alone. Empty when nothing was typed. */
  ownWords: string;
  /** The draft or details Basil proposed, when the message repeats them. */
  details: string;
}

const BLOCK_START = /\n\n(?=Item [\w-]+: )/;
const BLOCK = /^Item ([\w-]+): ([^\n]*)\nYour question: ([\s\S]*?)\nMy answer: ([^\n]*)(?:\nIn my own words: ([\s\S]*?))?(?:\nWhat you proposed:\n([\s\S]*))?$/;
const OWN_WORDS_ONLY = /^Item ([\w-]+): ([^\n]*)\nYour question: ([\s\S]*?)\nIn my own words: ([\s\S]*?)(?:\nWhat you proposed:\n([\s\S]*))?$/;
const NO_ANSWER = '(no answer)';

function parseBlock(block: string): SubmittedDecision | null {
  const withChoice = BLOCK.exec(block);
  if (withChoice) {
    const [, itemId, title, question, answer, ownWords, details] = withChoice;
    return {
      itemId,
      title: title.trim(),
      question: question.trim(),
      selected: answer.trim() === NO_ANSWER ? [] : answer.split('; ').map(value => value.trim()).filter(value => value !== ''),
      ownWords: (ownWords ?? '').trim(),
      details: (details ?? '').trim(),
    };
  }
  const typedOnly = OWN_WORDS_ONLY.exec(block);
  if (!typedOnly) return null;
  const [, itemId, title, question, ownWords, details] = typedOnly;
  return { itemId, title: title.trim(), question: question.trim(), selected: [], ownWords: ownWords.trim(), details: (details ?? '').trim() };
}

/** The decisions a message carries, or null when the text is not a message of decisions or cannot be read back whole, in which case the caller shows it as it is. */
export function parseDecisionsMessage(text: string | undefined): SubmittedDecision[] | null {
  const trimmed = (text ?? '').trim();
  if (!trimmed.startsWith(DECISIONS_MESSAGE_START)) return null;
  const separator = trimmed.indexOf('\n\n');
  if (separator < 0) return null;
  const decisions: SubmittedDecision[] = [];
  for (const block of trimmed.slice(separator + 2).split(BLOCK_START)) {
    const decision = parseBlock(block.trim());
    if (!decision) return null;
    decisions.push(decision);
  }
  return decisions.length > 0 ? decisions : null;
}

/** What a transcript heading or list calls a message of decisions, or null for an ordinary note. */
export function decisionsMessageLabel(text: string | undefined): string | null {
  const decisions = parseDecisionsMessage(text);
  if (!decisions) return null;
  return decisions.length === 1 ? 'You sent Basil your decision' : `You sent Basil your ${decisions.length} decisions`;
}

/** One line for a queued note that is a message of decisions: how many and on what, or null for an ordinary note. */
export function decisionsMessageSummary(text: string | undefined): string | null {
  const decisions = parseDecisionsMessage(text);
  if (!decisions) return null;
  const titles = decisions.slice(0, 3).map(decision => decision.title).join(', ');
  const more = decisions.length > 3 ? `, and ${decisions.length - 3} more` : '';
  return `${decisions.length === 1 ? 'Your decision' : `Your ${decisions.length} decisions`}: ${titles}${more}`;
}
