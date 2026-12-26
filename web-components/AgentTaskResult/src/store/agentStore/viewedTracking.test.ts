import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VIEWED_QUIET_MS } from './storeCore';
import { AgentStore } from './websocketHandlers';

const markViewed = vi.hoisted(() => vi.fn(async (_agentTaskId: string) => undefined));
vi.mock('../../services/agentTaskViewedApi', () => ({ markAgentTaskViewed: markViewed }));

beforeEach(() => {
  vi.useFakeTimers();
  markViewed.mockClear();
});

afterEach(() => vi.useRealTimers());

function twoTaskStore() {
  const store = new AgentStore();
  store.registerAgent('task-1');
  store.registerAgent('task-2');
  return store;
}

describe('recording that a task was viewed', () => {
  it('records the view when a task is selected', () => {
    const store = twoTaskStore();
    store.selectAgent('task-2');
    expect(markViewed).toHaveBeenCalledWith('task-2');
  });

  it('does not record a selection of a task the store does not have', () => {
    const store = twoTaskStore();
    store.selectAgent('nope');
    expect(markViewed).not.toHaveBeenCalled();
  });

  it('records an update to the open task once, after it goes quiet', () => {
    const store = twoTaskStore();
    store.selectAgent('task-1');
    markViewed.mockClear();
    store.updateStatus('task-1', 'processing');
    store.updateStatus('task-1', 'completed');
    vi.advanceTimersByTime(VIEWED_QUIET_MS - 1);
    expect(markViewed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(markViewed).toHaveBeenCalledTimes(1);
    expect(markViewed).toHaveBeenCalledWith('task-1');
  });

  it('does not count an update to a task that is not open as viewed', () => {
    const store = twoTaskStore();
    store.selectAgent('task-1');
    markViewed.mockClear();
    store.updateStatus('task-2', 'completed');
    vi.advanceTimersByTime(VIEWED_QUIET_MS * 2);
    expect(markViewed).not.toHaveBeenCalled();
    expect(store.getAgent('task-2')?.hasUnreadResult).toBe(true);
  });

  it('records at once when the reader leaves a task that updated while it was open, and not again later', () => {
    const store = twoTaskStore();
    store.selectAgent('task-1');
    markViewed.mockClear();
    store.updateStatus('task-1', 'completed');
    store.deselectAgent();
    expect(markViewed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(VIEWED_QUIET_MS * 2);
    expect(markViewed).toHaveBeenCalledTimes(1);
  });

  it('records nothing on leaving a task that did not update while it was open', () => {
    const store = twoTaskStore();
    store.selectAgent('task-1');
    markViewed.mockClear();
    store.deselectAgent();
    expect(markViewed).not.toHaveBeenCalled();
  });

  it('records the view of the task being left at once when the reader switches to another, and not again later', () => {
    const store = twoTaskStore();
    store.selectAgent('task-1');
    store.updateStatus('task-1', 'completed');
    markViewed.mockClear();
    store.selectAgent('task-2');
    expect(markViewed.mock.calls.map((call) => call[0])).toEqual(['task-1', 'task-2']);
    markViewed.mockClear();
    vi.advanceTimersByTime(VIEWED_QUIET_MS * 2);
    expect(markViewed).not.toHaveBeenCalled();
  });
});
