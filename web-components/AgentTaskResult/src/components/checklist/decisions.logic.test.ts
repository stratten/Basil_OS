// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { ChecklistAnswer, ChecklistDecision, ChecklistItem, ChecklistProposal } from '../../services/checklistApi';
import {
  answerLine,
  currentDecision,
  decisionState,
  hasProposal,
  initialAnswer,
  isAnswerComplete,
  isSuggestionLive,
  nextNeedingAnswer,
  openDecisionCount,
  openSequence,
  skipReasonText,
  sortDecisionItems,
  stagedDecisionIds,
  toggleOption,
  type DecisionItem,
} from './decisionPresentation';
import { describeSubmitProblems, submitStagedDecisions } from './decisionSubmit';
import { makeChecklistItem } from './checklistTestData';

function proposal(overrides: Partial<ChecklistProposal> = {}): ChecklistProposal {
  return {
    prompt: 'Send this reply?',
    input_type: 'yes_no',
    options: [],
    allow_multiple: false,
    details_markdown: '',
    suggested: { selected: [], text: '' },
    revision: 1,
    proposed_at: '2026-11-03 09:00:00',
    proposed_by_task_id: 'root-1',
    ...overrides,
  };
}

function decision(overrides: Partial<ChecklistDecision> = {}): ChecklistDecision {
  return { state: 'staged', answer: { selected: ['Yes'], text: '' }, proposal_revision: 1, decided_at: '2026-11-03 09:05:00', ...overrides };
}

function item(overrides: Partial<ChecklistItem> = {}): DecisionItem {
  return makeChecklistItem({ status: 'waiting_user', proposal: proposal(), ...overrides }) as DecisionItem;
}

describe('decision state', () => {
  it('reads undecided, staged, submitted, replaced and closed from the item', () => {
    expect(decisionState(item())).toBe('undecided');
    expect(decisionState(item({ decision: decision() }))).toBe('staged');
    expect(decisionState(item({ decision: decision({ state: 'submitted' }) }))).toBe('submitted');
    expect(decisionState(item({ decision: decision({ proposal_revision: 1 }), proposal: proposal({ revision: 2 }) }))).toBe('replaced');
    expect(decisionState(item({ status: 'done' }))).toBe('closed');
    expect(decisionState(item({ status: 'dropped', decision: decision() }))).toBe('closed');
  });

  it('ignores archived items and items without a proposal', () => {
    expect(hasProposal(makeChecklistItem())).toBe(false);
    expect(hasProposal(item({ archived_at: '2026-11-04 10:00:00' }))).toBe(false);
  });

  it('counts decisions that still need an answer or a submit, not sent or closed ones', () => {
    const items = [
      item({ id: 'a' }),
      item({ id: 'b', decision: decision() }),
      item({ id: 'c', decision: decision({ state: 'submitted' }) }),
      item({ id: 'd', status: 'done' }),
      makeChecklistItem({ id: 'e' }),
    ];
    expect(openDecisionCount(items)).toBe(2);
    expect(stagedDecisionIds(sortDecisionItems(items, new Set()))).toEqual(['b']);
  });
});

describe('decision ordering and answers', () => {
  it('lists what needs an answer first, then staged, skipped, sent, and closed, so skipped cards sink below every card that still needs an answer or a submit', () => {
    const items = [
      item({ id: 'closed', status: 'done', sort_order: 0 }),
      item({ id: 'sent', decision: decision({ state: 'submitted' }), sort_order: 1 }),
      item({ id: 'staged', decision: decision(), sort_order: 2 }),
      item({ id: 'skipped', sort_order: 3 }),
      item({ id: 'open', sort_order: 4 }),
    ];
    expect(sortDecisionItems(items, new Set(['skipped'])).map(entry => entry.id)).toEqual(['open', 'staged', 'skipped', 'sent', 'closed']);
  });

  it('starts a card empty, never from the suggestion, and from the staged answer while it applies', () => {
    const suggested = proposal({ suggested: { selected: ['Yes'], text: '' } });
    expect(initialAnswer(item({ proposal: suggested }))).toEqual({ selected: [], text: '' });
    expect(initialAnswer(item({ decision: decision({ answer: { selected: ['No'], text: '' } }) }))).toEqual({ selected: ['No'], text: '' });
    expect(initialAnswer(item({ decision: decision(), proposal: proposal({ revision: 2 }) }))).toEqual({ selected: [], text: '' });
  });

  it('needs a choice for option proposals and non-blank text for text proposals', () => {
    expect(isAnswerComplete(proposal(), { selected: [], text: '' })).toBe(false);
    expect(isAnswerComplete(proposal(), { selected: ['Yes'], text: '' })).toBe(true);
    expect(isAnswerComplete(proposal({ input_type: 'text' }), { selected: [], text: '   ' })).toBe(false);
    expect(isAnswerComplete(proposal({ input_type: 'text' }), { selected: [], text: 'Thursday' })).toBe(true);
  });

  it('toggles one choice for single-choice proposals and many for multiple-choice ones', () => {
    const single = proposal({ input_type: 'selection', options: ['A', 'B'] });
    const multiple = proposal({ input_type: 'selection', options: ['A', 'B'], allow_multiple: true });
    const empty: ChecklistAnswer = { selected: [], text: '' };

    expect(toggleOption(single, toggleOption(single, empty, 'A'), 'B').selected).toEqual(['B']);
    expect(toggleOption(single, toggleOption(single, empty, 'A'), 'A').selected).toEqual([]);
    expect(toggleOption(multiple, toggleOption(multiple, empty, 'A'), 'B').selected).toEqual(['A', 'B']);
    expect(toggleOption(multiple, { selected: ['A', 'B'], text: '' }, 'A').selected).toEqual(['B']);
  });

  it('summarizes an answer on one line and explains skip reasons', () => {
    expect(answerLine({ selected: ['A', 'B'], text: ' note ' })).toBe('A; B; note');
    expect(answerLine({ selected: [], text: '' })).toBe('No answer');
    expect(skipReasonText('replaced')).toContain('replaced by Basil');
    expect(skipReasonText('something_new')).toBe('could not be sent');
  });
});

describe('submitting staged decisions', () => {
  const messages = [{ text: 'first', item_ids: ['a', 'b'] }, { text: 'second', item_ids: ['c'] }];

  it('delivers every message and reports the items as sent', async () => {
    const actions = { submitDecisions: vi.fn().mockResolvedValue({ messages, skipped: [] }), revertDecisions: vi.fn() };
    const deliver = vi.fn().mockResolvedValue(undefined);

    const outcome = await submitStagedDecisions(actions, ['a', 'b', 'c'], deliver);

    expect(deliver.mock.calls.map(call => call[0])).toEqual(['first', 'second']);
    expect(outcome).toEqual({ sent: ['a', 'b', 'c'], returned: [], stuck: [], skipped: [] });
    expect(actions.revertDecisions).not.toHaveBeenCalled();
    expect(describeSubmitProblems(outcome, id => id)).toBeNull();
  });

  it('returns only the items of a failed message to staged and still delivers the others', async () => {
    const actions = { submitDecisions: vi.fn().mockResolvedValue({ messages, skipped: [] }), revertDecisions: vi.fn().mockResolvedValue({ reverted: ['c'], skipped: [] }) };
    const deliver = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);

    const outcome = await submitStagedDecisions(actions, ['a', 'b', 'c'], deliver);

    expect(actions.revertDecisions).toHaveBeenCalledWith(['a', 'b']);
    expect(outcome).toMatchObject({ sent: ['c'], returned: ['a', 'b'], stuck: [] });
    expect(describeSubmitProblems(outcome, id => id)).toContain('2 decisions, so they are staged again');
  });

  it('marks items stuck when the revert fails too, and names skipped items with the reason', async () => {
    const actions = {
      submitDecisions: vi.fn().mockResolvedValue({ messages: [messages[1]], skipped: [{ item_id: 'x', reason: 'replaced' }] }),
      revertDecisions: vi.fn().mockRejectedValue(new Error('down')),
    };

    const outcome = await submitStagedDecisions(actions, ['c', 'x'], vi.fn().mockRejectedValue(new Error('offline')));

    expect(outcome).toMatchObject({ sent: [], returned: [], stuck: ['c'] });
    const text = describeSubmitProblems(outcome, id => `Item ${id}`)!;
    expect(text).toContain('Return to staged');
    expect(text).toContain('"Item x" was replaced by Basil');
  });

  it('tells the user how many were sent when some did not fit, without listing each one', async () => {
    const actions = {
      submitDecisions: vi.fn().mockResolvedValue({
        messages: [{ text: 'fits', item_ids: ['a', 'b'] }],
        skipped: [{ item_id: 'c', reason: 'over_budget' }, { item_id: 'd', reason: 'over_budget' }],
      }),
      revertDecisions: vi.fn(),
    };

    const outcome = await submitStagedDecisions(actions, ['a', 'b', 'c', 'd'], vi.fn().mockResolvedValue(undefined));

    const text = describeSubmitProblems(outcome, id => `Item ${id}`)!;
    expect(text).toBe("Sent 2 of 4, because that is all this run's model can take in one message. The other 2 stay staged, so submit again once Basil has taken these in.");
    expect(text).not.toContain('Item c');
    expect(actions.revertDecisions).not.toHaveBeenCalled();
  });

  it('says so when none of the staged decisions fit, and names a decision that is too large for the model on its own', async () => {
    const actions = {
      submitDecisions: vi.fn().mockResolvedValue({ messages: [], skipped: [{ item_id: 'c', reason: 'over_budget' }, { item_id: 'big', reason: 'too_large' }] }),
      revertDecisions: vi.fn(),
    };
    const deliver = vi.fn();

    const outcome = await submitStagedDecisions(actions, ['c', 'big'], deliver);

    const text = describeSubmitProblems(outcome, id => `Item ${id}`)!;
    expect(deliver).not.toHaveBeenCalled();
    expect(text).toContain('That decision does not fit in one message for this run\'s model, so it stays staged.');
    expect(text).toContain('"Item big" is too long for this run\'s model to take, even on its own.');
  });

  it('delivers nothing when the submit itself fails', async () => {
    const actions = { submitDecisions: vi.fn().mockRejectedValue(new Error('API POST failed (409)')), revertDecisions: vi.fn() };
    const deliver = vi.fn();

    await expect(submitStagedDecisions(actions, ['a'], deliver)).rejects.toThrow('409');
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe('one-at-a-time sequence', () => {
  const first = item({ id: 'a', sort_order: 0 });
  const second = item({ id: 'b', sort_order: 1 });
  const third = item({ id: 'c', sort_order: 2 });
  const none: ReadonlySet<string> = new Set();

  it('keeps open decisions in the checklist order whatever their state, and leaves out sent and closed ones', () => {
    const sequence = openSequence([third, item({ id: 'sent', sort_order: 1, decision: decision({ state: 'submitted' }) }), item({ id: 'done', status: 'done' }), first, item({ id: 'staged', sort_order: 1, decision: decision() })]);

    expect(sequence.map(entry => entry.id)).toEqual(['a', 'staged', 'c']);
  });

  it('shows the card the reader is on, else the first that needs an answer, else the first open one', () => {
    const staged = item({ id: 'a', sort_order: 0, decision: decision() });
    const sequence = [staged, second, third];

    expect(currentDecision(sequence, 'c', none)?.id).toBe('c');
    expect(currentDecision(sequence, 'gone', none)?.id).toBe('b');
    expect(currentDecision(sequence, null, new Set(['b', 'c']))?.id).toBe('a');
    expect(currentDecision([], null, none)).toBeUndefined();
  });

  it('moves on to the next card that needs an answer, wrapping around, and passes over staged and skipped cards', () => {
    const staged = item({ id: 'b', sort_order: 1, decision: decision() });
    const sequence = [first, staged, third];

    expect(nextNeedingAnswer(sequence, 'a', none)).toBe('c');
    expect(nextNeedingAnswer(sequence, 'c', none)).toBe('a');
    expect(nextNeedingAnswer(sequence, 'a', new Set(['c']))).toBeNull();
    expect(nextNeedingAnswer([first], 'a', none)).toBeNull();
  });

  it('starts from the first card when the one just answered has already left the sequence', () => {
    expect(nextNeedingAnswer([second, third], 'a', none)).toBe('b');
    expect(nextNeedingAnswer([first, second], '', none)).toBe('a');
  });

  it('treats a replaced proposal as needing an answer again', () => {
    const replaced = item({ id: 'b', sort_order: 1, decision: decision({ proposal_revision: 1 }), proposal: proposal({ revision: 2 }) });

    expect(nextNeedingAnswer([first, replaced], 'a', new Set(['a']))).toBe('b');
  });
});

describe('isSuggestionLive', () => {
  const suggesting = (selected: string[], text = '') => proposal({ suggested: { selected, text } });

  it('is live while the card is empty and when only what Basil suggested is chosen, and ends the moment anything else is chosen or typed', () => {
    const yes = suggesting(['Yes']);
    expect(isSuggestionLive(yes, { selected: [], text: '' })).toBe(true);
    expect(isSuggestionLive(yes, { selected: ['Yes'], text: '' })).toBe(true);
    expect(isSuggestionLive(yes, { selected: ['No'], text: '' })).toBe(false);
    expect(isSuggestionLive(yes, { selected: ['Yes', 'No'], text: '' })).toBe(false);
    expect(isSuggestionLive(yes, { selected: [], text: 'Maybe later' })).toBe(false);
  });

  it('lets a multiple-choice suggestion be taken one option at a time without ending it', () => {
    const slots = suggesting(['Tue', 'Wed']);
    expect(isSuggestionLive(slots, { selected: ['Tue'], text: '' })).toBe(true);
    expect(isSuggestionLive(slots, { selected: ['Tue', 'Wed'], text: '' })).toBe(true);
    expect(isSuggestionLive(slots, { selected: ['Tue', 'Thu'], text: '' })).toBe(false);
  });

  it('treats typed text as live only while it is exactly the suggested text, and is never live without a suggestion', () => {
    const typed = suggesting([], 'Thursday at 3');
    expect(isSuggestionLive(typed, { selected: [], text: 'Thursday at 3' })).toBe(true);
    expect(isSuggestionLive(typed, { selected: [], text: ' Thursday at 3 ' })).toBe(true);
    expect(isSuggestionLive(typed, { selected: [], text: 'Thursday' })).toBe(false);
    expect(isSuggestionLive(proposal(), { selected: [], text: '' })).toBe(false);
  });
});
