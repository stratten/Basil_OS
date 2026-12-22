// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendRunMessage: vi.fn(),
  getAgent: vi.fn(),
  getCurrentTurnTaskId: vi.fn(),
  holdNoteForFollowUp: vi.fn(),
  trackSentNote: vi.fn(),
  addQueuedNote: vi.fn(),
  submitFollowUpTurn: vi.fn(),
}));

vi.mock('../../services/api', () => ({ sendRunMessage: mocks.sendRunMessage }));
vi.mock('../../store/agentStore', () => ({ agentStore: { getAgent: mocks.getAgent, getCurrentTurnTaskId: mocks.getCurrentTurnTaskId } }));
vi.mock('../../store/lateNoteStore', () => ({ holdNoteForFollowUp: mocks.holdNoteForFollowUp, trackSentNote: mocks.trackSentNote }));
vi.mock('../../store/queuedNotesStore', () => ({ addQueuedNote: mocks.addQueuedNote }));
vi.mock('./submitFollowUpTurn', () => ({ submitFollowUpTurn: mocks.submitFollowUpTurn }));

import { deliverDecisionMessage, sendNoteToRun } from './sendNoteToRun';

describe('sendNoteToRun', () => {
  beforeEach(() => {
    Object.values(mocks).forEach(mock => mock.mockReset());
    mocks.getAgent.mockReturnValue({ selectedModelId: 'model-a' });
  });

  it('queues a note the running turn accepted and watches it in case the run ends first', async () => {
    mocks.sendRunMessage.mockResolvedValue({ status: 'ok', message_id: 'msg-1' });

    const outcome = await sendNoteToRun({ text: 'hello', referencePaths: ['/a.txt'], rootId: 'root-1', turnTaskId: 'turn-2' });

    expect(outcome).toBe('queued');
    expect(mocks.sendRunMessage).toHaveBeenCalledWith('turn-2', 'hello', ['/a.txt']);
    expect(mocks.trackSentNote).toHaveBeenCalledWith('msg-1', 'root-1', 'turn-2', { text: 'hello', referencePaths: ['/a.txt'], modelId: 'model-a' });
    expect(mocks.addQueuedNote).toHaveBeenCalledWith('turn-2', { id: 'msg-1', text: 'hello', attachmentCount: 1 });
    expect(mocks.holdNoteForFollowUp).not.toHaveBeenCalled();
  });

  it('holds the note for the next follow-up when the run had already ended', async () => {
    mocks.sendRunMessage.mockResolvedValue({ status: 'run_not_working' });

    const outcome = await sendNoteToRun({ text: 'late', referencePaths: [], rootId: 'root-1', turnTaskId: 'turn-2' });

    expect(outcome).toBe('held_for_follow_up');
    expect(mocks.holdNoteForFollowUp).toHaveBeenCalledWith('root-1', 'turn-2', { text: 'late', referencePaths: [], modelId: 'model-a' });
    expect(mocks.addQueuedNote).not.toHaveBeenCalled();
  });

  it('marks a note the reader submitted with a button, so it is still sent if the task ended in failure', async () => {
    mocks.sendRunMessage.mockResolvedValueOnce({ status: 'run_not_working' });
    await sendNoteToRun({ text: 'decisions', referencePaths: [], rootId: 'root-1', turnTaskId: 'turn-2', explicit: true });
    expect(mocks.holdNoteForFollowUp).toHaveBeenCalledWith('root-1', 'turn-2', { text: 'decisions', referencePaths: [], modelId: 'model-a', explicit: true });

    mocks.sendRunMessage.mockResolvedValueOnce({ status: 'ok', message_id: 'msg-3' });
    await sendNoteToRun({ text: 'decisions', referencePaths: [], rootId: 'root-1', turnTaskId: 'turn-2', explicit: true });
    expect(mocks.trackSentNote).toHaveBeenCalledWith('msg-3', 'root-1', 'turn-2', { text: 'decisions', referencePaths: [], modelId: 'model-a', explicit: true });
  });

  it('queues without tracking when the backend gives no message id, and rejects when sending fails', async () => {
    mocks.sendRunMessage.mockResolvedValueOnce({ status: 'ok' });
    await sendNoteToRun({ text: 'x', referencePaths: [], rootId: 'root-1', turnTaskId: 'turn-2' });
    expect(mocks.trackSentNote).not.toHaveBeenCalled();
    expect(mocks.addQueuedNote).toHaveBeenCalledWith('turn-2', expect.objectContaining({ id: expect.stringMatching(/^local_/) }));

    mocks.sendRunMessage.mockRejectedValueOnce(new Error('offline'));
    await expect(sendNoteToRun({ text: 'y', referencePaths: [], rootId: 'root-1', turnTaskId: 'turn-2' })).rejects.toThrow('offline');
  });
});

describe('deliverDecisionMessage', () => {
  beforeEach(() => {
    Object.values(mocks).forEach(mock => mock.mockReset());
  });

  it('sends a note to the chain\'s current turn when the conversation is live in this window', async () => {
    mocks.getAgent.mockReturnValue({});
    mocks.getCurrentTurnTaskId.mockReturnValue('turn-3');
    mocks.sendRunMessage.mockResolvedValue({ status: 'ok', message_id: 'msg-9' });

    const outcome = await deliverDecisionMessage({ text: 'decisions', rootId: 'root-1', agentTaskId: 'turn-1' });

    expect(outcome).toBe('queued');
    expect(mocks.sendRunMessage).toHaveBeenCalledWith('turn-3', 'decisions', []);
    expect(mocks.submitFollowUpTurn).not.toHaveBeenCalled();
  });

  it('marks decisions as submitted by the reader, so a task that failed or was stopped is still continued with them', async () => {
    mocks.getAgent.mockReturnValue({});
    mocks.getCurrentTurnTaskId.mockReturnValue('turn-3');
    mocks.sendRunMessage.mockResolvedValue({ status: 'run_not_working' });

    await deliverDecisionMessage({ text: 'decisions', rootId: 'root-1', agentTaskId: 'turn-1' });

    expect(mocks.holdNoteForFollowUp).toHaveBeenCalledWith('root-1', 'turn-3', expect.objectContaining({ text: 'decisions', explicit: true }));
  });

  it('carries the decision item ids to the backend and onto the watched note, so taking the note back returns them to staged', async () => {
    mocks.getAgent.mockReturnValue({});
    mocks.getCurrentTurnTaskId.mockReturnValue('turn-3');
    mocks.sendRunMessage.mockResolvedValueOnce({ status: 'ok', message_id: 'msg-9' });
    await deliverDecisionMessage({ text: 'decisions', rootId: 'root-1', agentTaskId: 'turn-1', itemIds: ['item-1', 'item-2'] });
    expect(mocks.sendRunMessage).toHaveBeenCalledWith('turn-3', 'decisions', [], ['item-1', 'item-2']);
    expect(mocks.trackSentNote).toHaveBeenCalledWith('msg-9', 'root-1', 'turn-3', expect.objectContaining({ explicit: true, decisionItemIds: ['item-1', 'item-2'] }));

    mocks.sendRunMessage.mockResolvedValueOnce({ status: 'run_not_working' });
    await deliverDecisionMessage({ text: 'decisions', rootId: 'root-1', agentTaskId: 'turn-1', itemIds: ['item-1'] });
    expect(mocks.holdNoteForFollowUp).toHaveBeenCalledWith('root-1', 'turn-3', expect.objectContaining({ decisionItemIds: ['item-1'] }));
  });

  it('starts a follow-up turn on the chain when the conversation was reopened from history', async () => {
    mocks.getAgent.mockReturnValue(undefined);
    const displaySource = { agentTaskId: 'turn-1' };

    const outcome = await deliverDecisionMessage({ text: 'decisions', rootId: 'root-1', agentTaskId: 'turn-1', displaySource: displaySource as never });

    expect(outcome).toBe('follow_up_started');
    expect(mocks.submitFollowUpTurn).toHaveBeenCalledWith({
      content: 'decisions', displayPromptMarkdown: 'decisions', referencePaths: [], rootId: 'root-1', agentTaskId: 'turn-1', displaySource,
    });
    expect(mocks.sendRunMessage).not.toHaveBeenCalled();
  });
});
