// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getQueuedNotes: vi.fn(),
  cancelQueuedNote: vi.fn(),
  cancelHeldNote: vi.fn(),
  forgetSentNote: vi.fn(),
  revertChecklistDecisions: vi.fn(),
}));

vi.mock('../services/checklistApi', () => ({ revertChecklistDecisions: mocks.revertChecklistDecisions }));
vi.mock('../services/api', () => ({
  getQueuedNotes: mocks.getQueuedNotes,
  cancelQueuedNote: mocks.cancelQueuedNote,
}));
vi.mock('./lateNoteStore', () => {
  // Like the real store, one array for "nothing waiting", so a reader can tell that nothing changed.
  const nothingWaiting: never[] = [];
  return {
    cancelHeldNote: mocks.cancelHeldNote,
    forgetSentNote: mocks.forgetSentNote,
    getHeldNotes: () => nothingWaiting,
    subscribeHeldNotes: () => () => undefined,
  };
});

import { addQueuedNote, cancelWaitingNote, dropDeliveredNotes, refreshQueuedNotes, resetQueuedNotes } from './queuedNotesStore';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { useWaitingNotes, type WaitingNote } from './queuedNotesStore';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function serverNote(id: string, text = id, attachments = 0) {
  return { message_id: id, text, queued_at: '2026-11-20T17:00:00Z', attachment_count: attachments };
}

/** The notes the list would show for a task, read through the real hook. */
function listed(taskId: string): WaitingNote[] {
  let seen: readonly WaitingNote[] = [];
  const container = document.createElement('div');
  const root = createRoot(container);
  function Probe() {
    seen = useWaitingNotes(taskId, 'root-1');
    return null;
  }
  act(() => root.render(createElement(Probe)));
  act(() => root.unmount());
  return [...seen];
}

describe('queued notes', () => {
  beforeEach(() => {
    mocks.getQueuedNotes.mockReset();
    mocks.cancelQueuedNote.mockReset();
    mocks.cancelHeldNote.mockReset();
    mocks.forgetSentNote.mockReset();
    mocks.revertChecklistDecisions.mockReset();
    resetQueuedNotes();
  });

  it('shows exactly the notes the backend holds', async () => {
    mocks.getQueuedNotes.mockResolvedValue({ notes: [serverNote('a', 'First', 1), serverNote('b', 'Second')] });
    await refreshQueuedNotes('turn-1');
    expect(listed('turn-1')).toEqual([
      { id: 'a', text: 'First', attachmentCount: 1, kind: 'queued' },
      { id: 'b', text: 'Second', attachmentCount: 0, kind: 'queued' },
    ]);
    expect(listed('turn-2')).toEqual([]);
  });

  it('keeps the list as it was when the backend cannot be reached', async () => {
    addQueuedNote('turn-1', { id: 'a', text: 'Kept', attachmentCount: 0 });
    mocks.getQueuedNotes.mockRejectedValue(new Error('down'));
    await refreshQueuedNotes('turn-1');
    expect(listed('turn-1').map(note => note.text)).toEqual(['Kept']);
  });

  it('does not let an answer that left before a send undo the send', async () => {
    let answer: (value: { notes: ReturnType<typeof serverNote>[] }) => void = () => undefined;
    mocks.getQueuedNotes
      .mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }))
      .mockResolvedValueOnce({ notes: [serverNote('a', 'Just sent')] });

    const refreshing = refreshQueuedNotes('turn-1');
    addQueuedNote('turn-1', { id: 'a', text: 'Just sent', attachmentCount: 0 });
    answer({ notes: [] });
    await refreshing;

    expect(mocks.getQueuedNotes).toHaveBeenCalledTimes(2);
    expect(listed('turn-1').map(note => note.text)).toEqual(['Just sent']);
  });

  it('adds a sent note once, even if the same note is reported twice', () => {
    addQueuedNote('turn-1', { id: 'a', text: 'Once', attachmentCount: 0 });
    addQueuedNote('turn-1', { id: 'a', text: 'Once', attachmentCount: 0 });
    expect(listed('turn-1')).toHaveLength(1);
  });

  it('drops the notes the run has read and keeps the rest', () => {
    addQueuedNote('turn-1', { id: 'a', text: 'Read', attachmentCount: 0 });
    addQueuedNote('turn-1', { id: 'b', text: 'Waiting', attachmentCount: 0 });
    dropDeliveredNotes('turn-1', new Set(['a', 'unrelated']));
    expect(listed('turn-1').map(note => note.id)).toEqual(['b']);
    dropDeliveredNotes('turn-1', new Set());
    expect(listed('turn-1').map(note => note.id)).toEqual(['b']);
  });

  it('takes a queued note back on the backend, stops watching it, and hands back its text', async () => {
    addQueuedNote('turn-1', { id: 'a', text: 'Take back', attachmentCount: 0 });
    addQueuedNote('turn-1', { id: 'b', text: 'Stay', attachmentCount: 0 });
    mocks.cancelQueuedNote.mockResolvedValue({ success: true, status: 'canceled' });

    const outcome = await cancelWaitingNote('turn-1', 'root-1', { id: 'a', text: 'Take back', attachmentCount: 0, kind: 'queued' });

    expect(outcome).toEqual({ status: 'canceled', text: 'Take back' });
    expect(mocks.cancelQueuedNote).toHaveBeenCalledWith('turn-1', 'a');
    expect(mocks.forgetSentNote).toHaveBeenCalledWith('a');
    expect(listed('turn-1').map(note => note.id)).toEqual(['b']);
  });

  it('reports a note the run had already read, and refreshes instead of removing it blindly', async () => {
    addQueuedNote('turn-1', { id: 'a', text: 'Late', attachmentCount: 0 });
    mocks.cancelQueuedNote.mockRejectedValue(new Error('Basil has already read that note. (409)'));
    mocks.getQueuedNotes.mockResolvedValue({ notes: [] });

    const outcome = await cancelWaitingNote('turn-1', 'root-1', { id: 'a', text: 'Late', attachmentCount: 0, kind: 'queued' });
    await vi.waitFor(() => expect(listed('turn-1')).toEqual([]));

    expect(outcome).toEqual({ status: 'already_read' });
    expect(mocks.forgetSentNote).not.toHaveBeenCalled();
  });

  it('keeps the note and reports the reason when the cancel fails for any other reason', async () => {
    addQueuedNote('turn-1', { id: 'a', text: 'Stays', attachmentCount: 0 });
    mocks.cancelQueuedNote.mockRejectedValue(new Error('Backend is not reachable (503)'));

    const outcome = await cancelWaitingNote('turn-1', 'root-1', { id: 'a', text: 'Stays', attachmentCount: 0, kind: 'queued' });

    expect(outcome).toEqual({ status: 'failed', message: 'Backend is not reachable' });
    expect(listed('turn-1').map(note => note.id)).toEqual(['a']);
  });

  it('takes a held note back without asking the backend', async () => {
    mocks.cancelHeldNote.mockReturnValue({ text: 'Waiting for the task', referencePaths: [] });

    const outcome = await cancelWaitingNote('turn-1', 'root-1', { id: 'held_1', text: 'Waiting for the task', attachmentCount: 0, kind: 'held' });

    expect(outcome).toEqual({ status: 'canceled', text: 'Waiting for the task' });
    expect(mocks.cancelHeldNote).toHaveBeenCalledWith('root-1', 'held_1');
    expect(mocks.cancelQueuedNote).not.toHaveBeenCalled();
  });

  it('reports a held note that had already gone out as a follow-up', async () => {
    mocks.cancelHeldNote.mockReturnValue(undefined);
    const outcome = await cancelWaitingNote('turn-1', 'root-1', { id: 'held_1', text: 'Gone', attachmentCount: 0, kind: 'held' });
    expect(outcome).toEqual({ status: 'already_read' });
  });

  it('returns the decisions a held note carried to staged when the note is taken back', async () => {
    mocks.cancelHeldNote.mockReturnValue({ text: 'decisions', referencePaths: [], decisionItemIds: ['item-1', 'item-2'] });
    mocks.revertChecklistDecisions.mockResolvedValue({ reverted: ['item-1', 'item-2'], skipped: [] });

    const outcome = await cancelWaitingNote('turn-1', 'root-1', { id: 'held_1', text: 'decisions', attachmentCount: 0, kind: 'held' });

    expect(outcome).toEqual({ status: 'canceled', text: 'decisions' });
    expect(mocks.revertChecklistDecisions).toHaveBeenCalledWith('root-1', ['item-1', 'item-2']);
  });

  it('says so when a taken-back note\'s decisions could not be returned to staged', async () => {
    mocks.cancelHeldNote.mockReturnValue({ text: 'decisions', referencePaths: [], decisionItemIds: ['item-1'] });
    mocks.revertChecklistDecisions.mockRejectedValue(new Error('offline'));

    const outcome = await cancelWaitingNote('turn-1', 'root-1', { id: 'held_1', text: 'decisions', attachmentCount: 0, kind: 'held' });

    expect(outcome.status).toBe('failed');
    expect(outcome.status === 'failed' && outcome.message).toContain('Return to staged');
  });

  it('does not touch the checklist when a held note carried no decisions', async () => {
    mocks.cancelHeldNote.mockReturnValue({ text: 'plain', referencePaths: [] });
    await cancelWaitingNote('turn-1', 'root-1', { id: 'held_1', text: 'plain', attachmentCount: 0, kind: 'held' });
    expect(mocks.revertChecklistDecisions).not.toHaveBeenCalled();
  });
});
