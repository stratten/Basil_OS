import { describe, expect, it } from 'vitest';
import { decisionsMessageLabel, decisionsMessageSummary, DECISIONS_MESSAGE_START, parseDecisionsMessage } from './decisionsMessage';

const INTRO = `${DECISIONS_MESSAGE_START} Before you act on each one, check that the thread or record is still in the state the proposal assumed. If it changed, tell me and replace the proposal with a new one instead of acting. When an outcome has happened, update that checklist item.`;

const reply = [
  'Item 0a1b2c3d: Reply to Dana',
  'Your question: Send this reply to Dana?',
  'My answer: Yes',
  'In my own words: Make it a little warmer.\n\nAnd keep it short.',
  'What you proposed:\nHi Dana,\n\nThursday works.\n\nBest',
].join('\n');
const archive = ['Item 9f8e7d6c: Archive newsletter', 'Your question: Archive it?', 'My answer: No'].join('\n');
const typedOnly = ['Item 11112222: Pick a day', 'Your question: Which day?', 'In my own words: Friday, after lunch'].join('\n');
const several = ['Item 33334444: Pick tags', 'Your question: Which tags?', 'My answer: Work; Urgent; Follow up'].join('\n');
const message = (...blocks: string[]) => [INTRO, ...blocks].join('\n\n');

describe('reading a message of decisions back', () => {
  it('lays out each decision with its question, choice, own words and proposed details', () => {
    const decisions = parseDecisionsMessage(message(reply, archive))!;

    expect(decisions).toHaveLength(2);
    expect(decisions[0]).toEqual({
      itemId: '0a1b2c3d',
      title: 'Reply to Dana',
      question: 'Send this reply to Dana?',
      selected: ['Yes'],
      ownWords: 'Make it a little warmer.\n\nAnd keep it short.',
      details: 'Hi Dana,\n\nThursday works.\n\nBest',
    });
    expect(decisions[1]).toMatchObject({ title: 'Archive newsletter', selected: ['No'], ownWords: '', details: '' });
  });

  it('reads several chosen options, typed-only answers and an answer that is no answer', () => {
    const [many, typed, none] = parseDecisionsMessage(message(several, typedOnly, ['Item 55556666: Skip it', 'Your question: Anything?', 'My answer: (no answer)'].join('\n')))!;

    expect(many.selected).toEqual(['Work', 'Urgent', 'Follow up']);
    expect(typed).toMatchObject({ selected: [], ownWords: 'Friday, after lunch' });
    expect(none.selected).toEqual([]);
  });

  it('accepts the part marker an older split message carried on its first line', () => {
    const decisions = parseDecisionsMessage(message(archive).replace('checklist items.', 'checklist items. (message 1 of 2)'));

    expect(decisions).toHaveLength(1);
  });

  it('is not a message of decisions when it does not begin as one, has nothing after the introduction, or has a block it cannot read', () => {
    expect(parseDecisionsMessage('Use the Paris office')).toBeNull();
    expect(parseDecisionsMessage(undefined)).toBeNull();
    expect(parseDecisionsMessage(INTRO)).toBeNull();
    expect(parseDecisionsMessage(message(archive, 'Item 77778888: Broken block with no question'))).toBeNull();
  });

  it('names a transcript entry and a queued note by how many decisions it carries and on what', () => {
    expect(decisionsMessageLabel(message(archive))).toBe('You sent Basil your decision');
    expect(decisionsMessageLabel(message(reply, archive, several))).toBe('You sent Basil your 3 decisions');
    expect(decisionsMessageLabel('hello')).toBeNull();
    expect(decisionsMessageSummary(message(reply, archive))).toBe('Your 2 decisions: Reply to Dana, Archive newsletter');
    expect(decisionsMessageSummary(message(reply, archive, several, typedOnly))).toBe('Your 4 decisions: Reply to Dana, Archive newsletter, Pick tags, and 1 more');
    expect(decisionsMessageSummary('hello')).toBeNull();
  });
});
