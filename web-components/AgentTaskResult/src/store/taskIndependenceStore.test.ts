import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskIndependenceResult } from '../types';

const mocks = vi.hoisted(() => ({
  getTaskIndependence: vi.fn(),
  requestTaskIndependence: vi.fn(),
  resultListeners: new Set<(result: TaskIndependenceResult) => void>(),
}));

vi.mock('../services/api', () => ({ getTaskIndependence: mocks.getTaskIndependence }));

vi.mock('../services/bridge', () => ({
  requestTaskIndependence: mocks.requestTaskIndependence,
  registerTaskIndependenceResultHandler: (listener: (result: TaskIndependenceResult) => void) => {
    mocks.resultListeners.add(listener);
    return () => {
      mocks.resultListeners.delete(listener);
    };
  },
}));

import { getTaskIndependenceState, loadTaskIndependence, resetTaskIndependenceStore, setTaskIndependence } from './taskIndependenceStore';

function nativeAnswers(result: TaskIndependenceResult) {
  for (const listener of Array.from(mocks.resultListeners)) listener(result);
}

function lastRequest(): { requestId: string; rootTaskId: string; level: string } {
  const calls = mocks.requestTaskIndependence.mock.calls;
  return calls[calls.length - 1][0];
}

beforeEach(() => {
  resetTaskIndependenceStore();
  mocks.getTaskIndependence.mockReset();
  mocks.getTaskIndependence.mockResolvedValue({ level: 'independent', source: 'default', default_level: 'independent' });
  mocks.requestTaskIndependence.mockReset();
  mocks.resultListeners.clear();
});

describe('taskIndependenceStore', () => {
  it('is unusable until the backend has been read, then shows the level and the Settings default', async () => {
    expect(getTaskIndependenceState('root-1').loaded).toBe(false);
    mocks.getTaskIndependence.mockResolvedValueOnce({ level: 'careful', source: 'chain', default_level: 'balanced' });

    await loadTaskIndependence('root-1');

    expect(getTaskIndependenceState('root-1')).toMatchObject({ loaded: true, level: 'careful', defaultLevel: 'balanced', pending: false, error: null });
  });

  it('stays unusable when the read fails and can be read again later', async () => {
    mocks.getTaskIndependence.mockRejectedValueOnce(new Error('down'));
    await loadTaskIndependence('root-1');
    expect(getTaskIndependenceState('root-1').loaded).toBe(false);

    await loadTaskIndependence('root-1');
    expect(getTaskIndependenceState('root-1').loaded).toBe(true);
  });

  it('does nothing before the level is loaded, and when it is already the level asked for', async () => {
    setTaskIndependence('root-1', 'careful');
    expect(mocks.requestTaskIndependence).not.toHaveBeenCalled();

    await loadTaskIndependence('root-1');
    setTaskIndependence('root-1', 'independent');
    expect(mocks.requestTaskIndependence).not.toHaveBeenCalled();
  });

  it('shows the new level at once, asks native keyed by the chain, and keeps it when native applies it', async () => {
    await loadTaskIndependence('root-1');

    setTaskIndependence('root-1', 'careful');

    expect(getTaskIndependenceState('root-1')).toMatchObject({ level: 'careful', pending: true });
    const request = lastRequest();
    expect(request).toMatchObject({ rootTaskId: 'root-1', level: 'careful' });
    nativeAnswers({ requestId: request.requestId, rootTaskId: 'root-1', status: 'applied', level: 'careful', source: 'chain', defaultLevel: 'independent' });
    expect(getTaskIndependenceState('root-1')).toMatchObject({ level: 'careful', pending: false, error: null });
  });

  it('goes back to the earlier level and says why when native reports a failure', async () => {
    await loadTaskIndependence('root-1');
    setTaskIndependence('root-1', 'careful');

    nativeAnswers({ requestId: lastRequest().requestId, rootTaskId: 'root-1', status: 'failed', message: 'The independence setting could not be changed.' });

    expect(getTaskIndependenceState('root-1')).toMatchObject({ level: 'independent', pending: false, error: 'The independence setting could not be changed.' });
  });

  it('ignores a second change while the first is out and an answer for a request it did not make', async () => {
    await loadTaskIndependence('root-1');
    setTaskIndependence('root-1', 'careful');
    setTaskIndependence('root-1', 'balanced');
    expect(mocks.requestTaskIndependence).toHaveBeenCalledTimes(1);

    nativeAnswers({ requestId: 'someone-else', rootTaskId: 'root-1', status: 'applied', level: 'balanced' });
    expect(getTaskIndependenceState('root-1')).toMatchObject({ level: 'careful', pending: true });
  });

  it('does not let a read that was already out overwrite a change made after it', async () => {
    await loadTaskIndependence('root-1');
    let finishRead: (value: unknown) => void = () => undefined;
    mocks.getTaskIndependence.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; }));
    const read = loadTaskIndependence('root-1');

    setTaskIndependence('root-1', 'careful');
    finishRead({ level: 'independent', source: 'default', default_level: 'independent' });
    await read;

    expect(getTaskIndependenceState('root-1')).toMatchObject({ level: 'careful', pending: true });
  });

  it('keeps each chain separate', async () => {
    await loadTaskIndependence('root-1');
    mocks.getTaskIndependence.mockResolvedValueOnce({ level: 'balanced', source: 'chain', default_level: 'independent' });
    await loadTaskIndependence('root-2');

    expect(getTaskIndependenceState('root-1').level).toBe('independent');
    expect(getTaskIndependenceState('root-2').level).toBe('balanced');
  });
});
