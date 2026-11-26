import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  agents: new Map<string, Record<string, unknown>>(),
  listener: null as null | (() => void),
  unsubscribe: vi.fn(),
  submitFollowUpTurn: vi.fn(),
  requestFollowUpLineAdded: vi.fn(),
}));

vi.mock('./agentStore', () => ({
  agentStore: {
    getAgent: (rootId: string) => mocks.agents.get(rootId),
    subscribe: (listener: () => void) => {
      mocks.listener = listener;
      return mocks.unsubscribe;
    },
  },
}));
vi.mock('./followUpPrefillStore', () => ({ requestFollowUpLineAdded: mocks.requestFollowUpLineAdded }));
vi.mock('../app/agents/submitFollowUpTurn', () => ({ submitFollowUpTurn: mocks.submitFollowUpTurn }));

import { cancelHeldNote, forgetSentNote, getHeldNotes, holdNoteForFollowUp, resetLateNotes, subscribeHeldNotes, trackSentNote } from './lateNoteStore';

const note = (text: string, overrides: Record<string, unknown> = {}) => ({ text, referencePaths: [] as string[], modelId: 'model-a', ...overrides });

function guidanceEntry(noteId: string, status: string) {
  return {
    id: `entry-${noteId}`,
    timestamp: '2026-11-17T10:00:00Z',
    detail_kind: 'user_interaction',
    metadata: { user_interaction: { interaction_id: noteId, kind: 'guidance', status, prompt: 'x' } },
  };
}

function setAgent(rootId: string, fields: Record<string, unknown>): void {
  mocks.agents.set(rootId, { executionTimeline: [], isCanceled: false, ...fields });
}

function storeChanged(): void {
  mocks.listener?.();
}

describe('a note that arrives after its run has ended', () => {
  beforeEach(() => {
    resetLateNotes();
    mocks.agents.clear();
    mocks.listener = null;
    mocks.unsubscribe.mockReset();
    mocks.submitFollowUpTurn.mockReset();
    mocks.requestFollowUpLineAdded.mockReset();
  });

  it('is sent as a follow-up at once when the task has already finished', () => {
    setAgent('root-1', { status: 'completed' });

    holdNoteForFollowUp('root-1', 'turn-1', note('Also compare 2025', { referencePaths: ['/tmp/a.txt'] }));

    expect(mocks.submitFollowUpTurn).toHaveBeenCalledTimes(1);
    expect(mocks.submitFollowUpTurn).toHaveBeenCalledWith({
      content: 'Also compare 2025',
      displayPromptMarkdown: 'Also compare 2025',
      referencePaths: ['/tmp/a.txt'],
      rootId: 'root-1',
      agentTaskId: 'turn-1',
      modelId: 'model-a',
    });
  });

  it('waits for the task to finish, then goes out exactly once', () => {
    setAgent('root-1', { status: 'processing' });

    holdNoteForFollowUp('root-1', 'turn-1', note('Also compare 2025'));
    storeChanged();
    expect(mocks.submitFollowUpTurn).not.toHaveBeenCalled();

    setAgent('root-1', { status: 'completed' });
    storeChanged();
    storeChanged();

    expect(mocks.submitFollowUpTurn).toHaveBeenCalledTimes(1);
    expect(mocks.unsubscribe).toHaveBeenCalled();
  });

  it('combines several waiting notes into one follow-up with their attachments joined once', () => {
    setAgent('root-1', { status: 'processing' });

    holdNoteForFollowUp('root-1', 'turn-1', note('First', { referencePaths: ['/tmp/a.txt', '/tmp/b.txt'] }));
    holdNoteForFollowUp('root-1', 'turn-1', note('Second', { referencePaths: ['/tmp/b.txt'], modelId: 'model-b' }));
    setAgent('root-1', { status: 'completed' });
    storeChanged();

    expect(mocks.submitFollowUpTurn).toHaveBeenCalledTimes(1);
    expect(mocks.submitFollowUpTurn.mock.calls[0][0]).toMatchObject({
      content: 'First\n\nSecond',
      referencePaths: ['/tmp/a.txt', '/tmp/b.txt'],
      modelId: 'model-b',
    });
  });

  it('goes back into the follow-up box instead of being sent when the task failed', () => {
    setAgent('root-1', { status: 'processing' });

    holdNoteForFollowUp('root-1', 'turn-1', note('Try again'));
    setAgent('root-1', { status: 'failed' });
    storeChanged();

    expect(mocks.submitFollowUpTurn).not.toHaveBeenCalled();
    expect(mocks.requestFollowUpLineAdded).toHaveBeenCalledWith('root-1', 'Try again');
  });

  it('goes back into the follow-up box instead of being sent when the task was stopped', () => {
    setAgent('root-1', { status: 'processing', isCanceled: true });

    holdNoteForFollowUp('root-1', 'turn-1', note('Never mind that'));

    expect(mocks.submitFollowUpTurn).not.toHaveBeenCalled();
    expect(mocks.requestFollowUpLineAdded).toHaveBeenCalledWith('root-1', 'Never mind that');
  });

  it('sends what the reader submitted with a button as a follow-up even when the task failed or was stopped, and never as lines in the follow-up box', () => {
    setAgent('root-1', { status: 'failed' });
    holdNoteForFollowUp('root-1', 'turn-1', note('My decisions', { explicit: true }));

    expect(mocks.requestFollowUpLineAdded).not.toHaveBeenCalled();
    expect(mocks.submitFollowUpTurn).toHaveBeenCalledWith(expect.objectContaining({ content: 'My decisions', displayPromptMarkdown: 'My decisions', rootId: 'root-1', agentTaskId: 'turn-1' }));

    mocks.submitFollowUpTurn.mockReset();
    setAgent('root-2', { status: 'processing', isCanceled: true });
    holdNoteForFollowUp('root-2', 'turn-2', note('More decisions', { explicit: true }));

    expect(mocks.requestFollowUpLineAdded).not.toHaveBeenCalled();
    expect(mocks.submitFollowUpTurn).toHaveBeenCalledWith(expect.objectContaining({ content: 'More decisions', rootId: 'root-2' }));
  });

  it('puts a typed note back in the box and sends the submitted one when a stopped task has both waiting', () => {
    setAgent('root-1', { status: 'processing' });
    holdNoteForFollowUp('root-1', 'turn-1', note('Typed while it worked'));
    holdNoteForFollowUp('root-1', 'turn-1', note('My decisions', { explicit: true }));
    setAgent('root-1', { status: 'failed' });
    storeChanged();

    expect(mocks.requestFollowUpLineAdded).toHaveBeenCalledTimes(1);
    expect(mocks.requestFollowUpLineAdded).toHaveBeenCalledWith('root-1', 'Typed while it worked');
    expect(mocks.submitFollowUpTurn).toHaveBeenCalledTimes(1);
    expect(mocks.submitFollowUpTurn).toHaveBeenCalledWith(expect.objectContaining({ content: 'My decisions' }));
  });

  it('still cannot continue a conversation that is no longer in the store, even for what the reader submitted', () => {
    holdNoteForFollowUp('root-gone', 'turn-1', note('My decisions', { explicit: true }));

    expect(mocks.submitFollowUpTurn).not.toHaveBeenCalled();
    expect(mocks.requestFollowUpLineAdded).toHaveBeenCalledWith('root-gone', 'My decisions');
  });

  it('goes back into the follow-up box when the conversation is no longer in the store', () => {
    holdNoteForFollowUp('root-gone', 'turn-1', note('Still wanted'));

    expect(mocks.submitFollowUpTurn).not.toHaveBeenCalled();
    expect(mocks.requestFollowUpLineAdded).toHaveBeenCalledWith('root-gone', 'Still wanted');
  });
});

describe('a note Basil accepted but did not read', () => {
  beforeEach(() => {
    resetLateNotes();
    mocks.agents.clear();
    mocks.listener = null;
    mocks.unsubscribe.mockReset();
    mocks.submitFollowUpTurn.mockReset();
    mocks.requestFollowUpLineAdded.mockReset();
  });

  it('becomes a follow-up when it is recorded as not delivered and the task finishes', () => {
    setAgent('root-1', { status: 'processing', executionTimeline: [guidanceEntry('note-1', 'waiting')] });
    trackSentNote('note-1', 'root-1', 'turn-1', note('Mind the date range'));

    storeChanged();
    expect(mocks.submitFollowUpTurn).not.toHaveBeenCalled();

    setAgent('root-1', { status: 'completed', executionTimeline: [guidanceEntry('note-1', 'canceled')] });
    storeChanged();
    storeChanged();

    expect(mocks.submitFollowUpTurn).toHaveBeenCalledTimes(1);
    expect(mocks.submitFollowUpTurn.mock.calls[0][0]).toMatchObject({ content: 'Mind the date range', rootId: 'root-1' });
  });

  it('is left alone once Basil has read it, even though the task then finishes', () => {
    setAgent('root-1', { status: 'processing', executionTimeline: [guidanceEntry('note-1', 'waiting')] });
    trackSentNote('note-1', 'root-1', 'turn-1', note('Mind the date range'));

    setAgent('root-1', { status: 'processing', executionTimeline: [guidanceEntry('note-1', 'resolved')] });
    storeChanged();
    setAgent('root-1', { status: 'completed', executionTimeline: [guidanceEntry('note-1', 'resolved')] });
    storeChanged();

    expect(mocks.submitFollowUpTurn).not.toHaveBeenCalled();
    expect(mocks.requestFollowUpLineAdded).not.toHaveBeenCalled();
    expect(mocks.unsubscribe).toHaveBeenCalled();
  });

  it('is not guessed at from the task finishing before its record appears', () => {
    setAgent('root-1', { status: 'processing', executionTimeline: [] });
    trackSentNote('note-1', 'root-1', 'turn-1', note('Mind the date range'));

    setAgent('root-1', { status: 'completed', executionTimeline: [] });
    storeChanged();

    expect(mocks.submitFollowUpTurn).not.toHaveBeenCalled();
  });
});

describe('notes waiting for their task to finish, as the queued list sees them', () => {
  beforeEach(() => {
    resetLateNotes();
    mocks.agents.clear();
    mocks.listener = null;
    mocks.unsubscribe.mockReset();
    mocks.submitFollowUpTurn.mockReset();
    mocks.requestFollowUpLineAdded.mockReset();
  });

  it('lists each waiting note with its own id, text and file count, and keeps the same array until something changes', () => {
    setAgent('root-1', { status: 'processing' });
    holdNoteForFollowUp('root-1', 'turn-1', note('First', { referencePaths: ['/tmp/a.txt', '/tmp/b.txt'] }));
    holdNoteForFollowUp('root-1', 'turn-1', note('Second'));

    const held = getHeldNotes('root-1');
    expect(held.map(entry => [entry.text, entry.attachmentCount])).toEqual([['First', 2], ['Second', 0]]);
    expect(new Set(held.map(entry => entry.id)).size).toBe(2);
    expect(getHeldNotes('root-1')).toBe(held);
    expect(getHeldNotes('another-root')).toEqual([]);
    expect(getHeldNotes('another-root')).toBe(getHeldNotes('also-empty'));
  });

  it('tells subscribers when a note is held, taken back, and sent', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeHeldNotes(listener);
    setAgent('root-1', { status: 'processing' });

    holdNoteForFollowUp('root-1', 'turn-1', note('Waiting'));
    expect(listener).toHaveBeenCalledTimes(1);

    const [{ id }] = getHeldNotes('root-1');
    cancelHeldNote('root-1', id);
    expect(listener).toHaveBeenCalledTimes(2);

    holdNoteForFollowUp('root-1', 'turn-1', note('Goes out'));
    setAgent('root-1', { status: 'completed' });
    storeChanged();
    expect(getHeldNotes('root-1')).toEqual([]);
    expect(listener.mock.calls.length).toBeGreaterThanOrEqual(4);

    unsubscribe();
    listener.mockClear();
    holdNoteForFollowUp('root-1', 'turn-1', note('Unheard'));
    expect(listener).not.toHaveBeenCalled();
  });

  it('never sends a note that was taken back, and still sends the others once', () => {
    setAgent('root-1', { status: 'processing' });
    holdNoteForFollowUp('root-1', 'turn-1', note('Keep'));
    holdNoteForFollowUp('root-1', 'turn-1', note('Take back'));
    const taken = getHeldNotes('root-1')[1];

    expect(cancelHeldNote('root-1', taken.id)).toEqual(expect.objectContaining({ text: 'Take back' }));
    expect(getHeldNotes('root-1').map(entry => entry.text)).toEqual(['Keep']);

    setAgent('root-1', { status: 'completed' });
    storeChanged();
    expect(mocks.submitFollowUpTurn).toHaveBeenCalledTimes(1);
    expect(mocks.submitFollowUpTurn).toHaveBeenCalledWith(expect.objectContaining({ content: 'Keep' }));
  });

  it('sends nothing when the only waiting note was taken back', () => {
    setAgent('root-1', { status: 'processing' });
    holdNoteForFollowUp('root-1', 'turn-1', note('Only one'));
    cancelHeldNote('root-1', getHeldNotes('root-1')[0].id);

    setAgent('root-1', { status: 'completed' });
    storeChanged();
    expect(mocks.submitFollowUpTurn).not.toHaveBeenCalled();
    expect(mocks.requestFollowUpLineAdded).not.toHaveBeenCalled();
  });

  it('finds nothing to take back for an unknown note, a note of another conversation, or one that already went out', () => {
    setAgent('root-1', { status: 'processing' });
    holdNoteForFollowUp('root-1', 'turn-1', note('Waiting'));
    const [{ id }] = getHeldNotes('root-1');

    expect(cancelHeldNote('root-1', 'held_unknown')).toBeUndefined();
    expect(cancelHeldNote('root-2', id)).toBeUndefined();

    setAgent('root-1', { status: 'completed' });
    storeChanged();
    expect(cancelHeldNote('root-1', id)).toBeUndefined();
  });

  it('stops watching an accepted note the reader took back, so it is not sent as a follow-up when the task finishes', () => {
    setAgent('root-1', { status: 'processing' });
    trackSentNote('note-1', 'root-1', 'turn-1', note('Taken back'));

    forgetSentNote('note-1');
    setAgent('root-1', { status: 'completed', executionTimeline: [guidanceEntry('note-1', 'canceled')] });
    storeChanged();

    expect(mocks.submitFollowUpTurn).not.toHaveBeenCalled();
    expect(getHeldNotes('root-1')).toEqual([]);
  });
});
