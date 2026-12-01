import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskAutoApproveConfirmationRequest, TaskAutoApproveResult } from '../types';

const mocks = vi.hoisted(() => ({
  getTaskAutoApprove: vi.fn(),
  requestTaskAutoApprove: vi.fn(),
  answerTaskAutoApproveConfirmation: vi.fn(),
  resultListeners: new Set<(result: TaskAutoApproveResult) => void>(),
  confirmationListeners: new Set<(request: TaskAutoApproveConfirmationRequest) => void>(),
}));

vi.mock('../services/api', () => ({ getTaskAutoApprove: mocks.getTaskAutoApprove }));

vi.mock('../services/bridge', () => ({
  requestTaskAutoApprove: mocks.requestTaskAutoApprove,
  answerTaskAutoApproveConfirmation: mocks.answerTaskAutoApproveConfirmation,
  registerTaskAutoApproveConfirmationHandler: (listener: (request: TaskAutoApproveConfirmationRequest) => void) => {
    mocks.confirmationListeners.add(listener);
    return () => {
      mocks.confirmationListeners.delete(listener);
    };
  },
  registerTaskAutoApproveResultHandler: (listener: (result: TaskAutoApproveResult) => void) => {
    mocks.resultListeners.add(listener);
    return () => {
      mocks.resultListeners.delete(listener);
    };
  },
}));

import {
  answerTaskAutoApproveConfirmation,
  getTaskAutoApproveConfirmation,
  getTaskAutoApproveState,
  loadTaskAutoApprove,
  resetTaskAutoApproveStore,
  setTaskAutoApprove,
} from './taskAutoApproveStore';

function nativeAnswers(result: Partial<TaskAutoApproveResult> & Pick<TaskAutoApproveResult, 'requestId' | 'rootTaskId'>) {
  const full: TaskAutoApproveResult = { status: 'applied', enabled: true, ...result };
  for (const listener of Array.from(mocks.resultListeners)) listener(full);
}

function nativeAsks(request: TaskAutoApproveConfirmationRequest) {
  for (const listener of Array.from(mocks.confirmationListeners)) listener(request);
}

function lastRequest(): { requestId: string; rootTaskId: string; enabled: boolean } {
  const calls = mocks.requestTaskAutoApprove.mock.calls;
  return calls[calls.length - 1][0];
}

beforeEach(() => {
  resetTaskAutoApproveStore();
  mocks.getTaskAutoApprove.mockReset();
  mocks.getTaskAutoApprove.mockResolvedValue({ enabled: false });
  mocks.requestTaskAutoApprove.mockReset();
  mocks.answerTaskAutoApproveConfirmation.mockReset();
  mocks.resultListeners.clear();
  mocks.confirmationListeners.clear();
});

describe('taskAutoApproveStore', () => {
  it('reads off for a chain nobody has touched', () => {
    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: false, pending: false, error: null });
  });

  it('turning it on only asks native and leaves the switch off until native answers', () => {
    setTaskAutoApprove('root-1', true);

    expect(mocks.requestTaskAutoApprove).toHaveBeenCalledTimes(1);
    expect(lastRequest()).toEqual({ requestId: expect.any(String), rootTaskId: 'root-1', enabled: true });
    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: false, pending: true, error: null });
  });

  it('applies native\'s answer: on, no longer pending', () => {
    setTaskAutoApprove('root-1', true);

    nativeAnswers({ requestId: lastRequest().requestId, rootTaskId: 'root-1', enabled: true });

    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: true, pending: false, error: null });
  });

  it('keeps the switch off, with no error, when the user declines the confirmation', () => {
    setTaskAutoApprove('root-1', true);

    nativeAnswers({ requestId: lastRequest().requestId, rootTaskId: 'root-1', status: 'declined', enabled: false });

    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: false, pending: false, error: null });
  });

  it('keeps the switch off and says why when native could not change it', () => {
    setTaskAutoApprove('root-1', true);

    nativeAnswers({ requestId: lastRequest().requestId, rootTaskId: 'root-1', status: 'failed', enabled: false, message: 'Basil is not running.' });

    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: false, pending: false, error: 'Basil is not running.' });
  });

  it('gives a failure with no message a plain one', () => {
    setTaskAutoApprove('root-1', true);

    nativeAnswers({ requestId: lastRequest().requestId, rootTaskId: 'root-1', status: 'failed', enabled: false });

    expect(getTaskAutoApproveState('root-1').error).toBe('Auto-approve could not be changed.');
  });

  it('clears an earlier error when the user tries again', () => {
    setTaskAutoApprove('root-1', true);
    nativeAnswers({ requestId: lastRequest().requestId, rootTaskId: 'root-1', status: 'failed', enabled: false, message: 'No.' });

    setTaskAutoApprove('root-1', true);

    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: false, pending: true, error: null });
  });

  it('turns it off the same way once it is on', () => {
    setTaskAutoApprove('root-1', true);
    nativeAnswers({ requestId: lastRequest().requestId, rootTaskId: 'root-1', enabled: true });

    setTaskAutoApprove('root-1', false);
    expect(lastRequest()).toEqual({ requestId: expect.any(String), rootTaskId: 'root-1', enabled: false });
    nativeAnswers({ requestId: lastRequest().requestId, rootTaskId: 'root-1', enabled: false });

    expect(getTaskAutoApproveState('root-1').enabled).toBe(false);
  });

  it('sends one request at a time for a chain, and none for a state it is already in', () => {
    setTaskAutoApprove('root-1', true);
    setTaskAutoApprove('root-1', true);
    setTaskAutoApprove('root-1', false);
    expect(mocks.requestTaskAutoApprove).toHaveBeenCalledTimes(1);

    nativeAnswers({ requestId: lastRequest().requestId, rootTaskId: 'root-1', enabled: true });
    setTaskAutoApprove('root-1', true);
    expect(mocks.requestTaskAutoApprove).toHaveBeenCalledTimes(1);
  });

  it('keeps each chain\'s switch separate', () => {
    setTaskAutoApprove('root-1', true);
    nativeAnswers({ requestId: lastRequest().requestId, rootTaskId: 'root-1', enabled: true });

    expect(getTaskAutoApproveState('root-2').enabled).toBe(false);
  });

  it('ignores an answer to a request it did not make', () => {
    setTaskAutoApprove('root-1', true);

    nativeAnswers({ requestId: 'someone-elses-request', rootTaskId: 'root-1', enabled: true });

    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: false, pending: true, error: null });
  });

  it('applies an answer only once', () => {
    setTaskAutoApprove('root-1', true);
    const { requestId } = lastRequest();
    nativeAnswers({ requestId, rootTaskId: 'root-1', enabled: true });

    nativeAnswers({ requestId, rootTaskId: 'root-1', status: 'failed', enabled: false, message: 'Late.' });

    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: true, pending: false, error: null });
  });

  it('shows a chain whose switch was turned on earlier as on, reading the backend once', async () => {
    mocks.getTaskAutoApprove.mockResolvedValue({ enabled: true });

    await loadTaskAutoApprove('root-1');
    await loadTaskAutoApprove('root-1');

    expect(mocks.getTaskAutoApprove).toHaveBeenCalledTimes(1);
    expect(mocks.getTaskAutoApprove).toHaveBeenCalledWith('root-1');
    expect(getTaskAutoApproveState('root-1').enabled).toBe(true);
  });

  it('leaves the switch off when the backend cannot be read, and tries again next time', async () => {
    mocks.getTaskAutoApprove.mockRejectedValueOnce(new Error('offline'));

    await loadTaskAutoApprove('root-1');
    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: false, pending: false, error: null });

    mocks.getTaskAutoApprove.mockResolvedValueOnce({ enabled: true });
    await loadTaskAutoApprove('root-1');
    expect(getTaskAutoApproveState('root-1').enabled).toBe(true);
  });

  it('does not let a slow read overwrite a change made while it was out', async () => {
    let finishRead: (value: { enabled: boolean }) => void = () => undefined;
    mocks.getTaskAutoApprove.mockReturnValue(new Promise((resolve) => { finishRead = resolve; }));

    const reading = loadTaskAutoApprove('root-1');
    setTaskAutoApprove('root-1', true);
    finishRead({ enabled: false });
    await reading;

    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: false, pending: true, error: null });
    nativeAnswers({ requestId: lastRequest().requestId, rootTaskId: 'root-1', enabled: true });
    expect(getTaskAutoApproveState('root-1').enabled).toBe(true);
  });
});

describe('taskAutoApproveStore confirmation', () => {
  const QUESTION = { title: 'Approve every command for this task?', message: 'Basil will run every command.' };

  it('has no question until native asks one', () => {
    expect(getTaskAutoApproveConfirmation('root-1')).toBeNull();
    setTaskAutoApprove('root-1', true);
    expect(getTaskAutoApproveConfirmation('root-1')).toBeNull();
  });

  it('holds the question native asks for the chain that made the request, and leaves the switch pending', () => {
    setTaskAutoApprove('root-1', true);
    const { requestId } = lastRequest();

    nativeAsks({ requestId, ...QUESTION });

    expect(getTaskAutoApproveConfirmation('root-1')).toEqual({ requestId, ...QUESTION });
    expect(getTaskAutoApproveConfirmation('root-2')).toBeNull();
    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: false, pending: true, error: null });
  });

  it('sends native a yes for the request and closes the question, keeping the switch pending until native reports', () => {
    setTaskAutoApprove('root-1', true);
    const { requestId } = lastRequest();
    nativeAsks({ requestId, ...QUESTION });

    answerTaskAutoApproveConfirmation('root-1', true);

    expect(mocks.answerTaskAutoApproveConfirmation).toHaveBeenCalledWith({ requestId, allow: true });
    expect(getTaskAutoApproveConfirmation('root-1')).toBeNull();
    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: false, pending: true, error: null });

    nativeAnswers({ requestId, rootTaskId: 'root-1', enabled: true });
    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: true, pending: false, error: null });
  });

  it('sends native a no, and the switch stays off without an error once native reports the decline', () => {
    setTaskAutoApprove('root-1', true);
    const { requestId } = lastRequest();
    nativeAsks({ requestId, ...QUESTION });

    answerTaskAutoApproveConfirmation('root-1', false);
    nativeAnswers({ requestId, rootTaskId: 'root-1', status: 'declined', enabled: false });

    expect(mocks.answerTaskAutoApproveConfirmation).toHaveBeenCalledWith({ requestId, allow: false });
    expect(getTaskAutoApproveState('root-1')).toEqual({ enabled: false, pending: false, error: null });
  });

  it('sends one answer however many times it is answered', () => {
    setTaskAutoApprove('root-1', true);
    nativeAsks({ requestId: lastRequest().requestId, ...QUESTION });

    answerTaskAutoApproveConfirmation('root-1', true);
    answerTaskAutoApproveConfirmation('root-1', true);
    answerTaskAutoApproveConfirmation('root-1', false);

    expect(mocks.answerTaskAutoApproveConfirmation).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when there is no question to answer', () => {
    answerTaskAutoApproveConfirmation('root-1', true);

    expect(mocks.answerTaskAutoApproveConfirmation).not.toHaveBeenCalled();
  });

  it('tells native no, and shows nothing, for a question about a request it did not make', () => {
    setTaskAutoApprove('root-1', true);

    nativeAsks({ requestId: 'someone-elses-request', ...QUESTION });

    expect(mocks.answerTaskAutoApproveConfirmation).toHaveBeenCalledWith({ requestId: 'someone-elses-request', allow: false });
    expect(getTaskAutoApproveConfirmation('root-1')).toBeNull();
  });

  it('drops an open question when native reports that the request ended', () => {
    setTaskAutoApprove('root-1', true);
    const { requestId } = lastRequest();
    nativeAsks({ requestId, ...QUESTION });

    nativeAnswers({ requestId, rootTaskId: 'root-1', status: 'declined', enabled: false });

    expect(getTaskAutoApproveConfirmation('root-1')).toBeNull();
  });

  it('forgets a question when the store is reset', () => {
    setTaskAutoApprove('root-1', true);
    nativeAsks({ requestId: lastRequest().requestId, ...QUESTION });

    resetTaskAutoApproveStore();

    expect(getTaskAutoApproveConfirmation('root-1')).toBeNull();
    expect(mocks.confirmationListeners.size).toBe(0);
  });
});
