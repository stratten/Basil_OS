import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIVE_AGENT_TASKS_REFRESH_MS, useActiveAgentTasks } from './useActiveAgentTasks';

const apiMocks = vi.hoisted(() => ({ getActiveAgentTasks: vi.fn() }));
const websocketMocks = vi.hoisted(() => {
  const handlers: Array<(event: { agent_task_id?: string; event_type?: string }) => void> = [];
  const connectHandlers: Array<() => void> = [];
  return {
    handlers,
    connectHandlers,
    emit(event: { agent_task_id?: string; event_type?: string }) {
      for (const handler of [...handlers]) handler(event);
    },
    subscribe: vi.fn((handler: (event: { agent_task_id?: string; event_type?: string }) => void) => {
      handlers.push(handler);
      return () => {
        const index = handlers.indexOf(handler);
        if (index !== -1) handlers.splice(index, 1);
      };
    }),
    onConnect: vi.fn((handler: () => void) => {
      connectHandlers.push(handler);
      return () => {
        const index = connectHandlers.indexOf(handler);
        if (index !== -1) connectHandlers.splice(index, 1);
      };
    }),
  };
});

vi.mock('../services/api', () => apiMocks);
vi.mock('../services/websocket', () => ({
  basilBoardWebSocket: { subscribe: websocketMocks.subscribe, onConnect: websocketMocks.onConnect },
}));

const running = { id: 'a1', status: 'processing', root_task_id: 'a1', origin_type: null };

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('useActiveAgentTasks', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    apiMocks.getActiveAgentTasks.mockReset();
    apiMocks.getActiveAgentTasks.mockResolvedValue({ agents: [running] });
    websocketMocks.handlers.splice(0);
    websocketMocks.connectHandlers.splice(0);
  });
  afterEach(() => vi.useRealTimers());

  it('reads the running tasks when it mounts', async () => {
    const { result } = renderHook(() => useActiveAgentTasks());
    await settle();

    expect(result.current).toEqual([running]);
  });

  it('reads nothing and listens to nothing while disabled', async () => {
    const { result } = renderHook(() => useActiveAgentTasks(false));
    await settle();

    expect(apiMocks.getActiveAgentTasks).not.toHaveBeenCalled();
    expect(websocketMocks.handlers).toHaveLength(0);
    expect(result.current).toEqual([]);
  });

  it('reads again once after a burst of events that name an agent task, without restarting the wait for each', async () => {
    renderHook(() => useActiveAgentTasks());
    await settle();
    expect(apiMocks.getActiveAgentTasks).toHaveBeenCalledTimes(1);

    act(() => websocketMocks.emit({ agent_task_id: 'a1' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACTIVE_AGENT_TASKS_REFRESH_MS - 100);
    });
    act(() => websocketMocks.emit({ agent_task_id: 'a1' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(apiMocks.getActiveAgentTasks).toHaveBeenCalledTimes(2);
  });

  it('reads again when the task list changed, and ignores an event about something else', async () => {
    renderHook(() => useActiveAgentTasks());
    await settle();

    act(() => websocketMocks.emit({ event_type: 'conversation_token' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACTIVE_AGENT_TASKS_REFRESH_MS * 2);
    });
    expect(apiMocks.getActiveAgentTasks).toHaveBeenCalledTimes(1);

    act(() => websocketMocks.emit({ event_type: 'agent_tasks_changed' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACTIVE_AGENT_TASKS_REFRESH_MS);
    });
    expect(apiMocks.getActiveAgentTasks).toHaveBeenCalledTimes(2);
  });

  it('shows a finished task as gone after the next read', async () => {
    const { result } = renderHook(() => useActiveAgentTasks());
    await settle();
    apiMocks.getActiveAgentTasks.mockResolvedValue({ agents: [] });

    act(() => websocketMocks.emit({ agent_task_id: 'a1' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACTIVE_AGENT_TASKS_REFRESH_MS);
    });
    await settle();

    expect(result.current).toEqual([]);
  });

  it('reads again when the socket reconnects', async () => {
    renderHook(() => useActiveAgentTasks());
    await settle();

    act(() => websocketMocks.connectHandlers.forEach((handler) => handler()));
    await settle();

    expect(apiMocks.getActiveAgentTasks).toHaveBeenCalledTimes(2);
  });

  it('keeps the last list when a read fails, and keeps the same array when nothing changed', async () => {
    const { result } = renderHook(() => useActiveAgentTasks());
    await settle();
    const first = result.current;

    apiMocks.getActiveAgentTasks.mockRejectedValueOnce(new Error('offline'));
    act(() => websocketMocks.emit({ agent_task_id: 'a1' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACTIVE_AGENT_TASKS_REFRESH_MS);
    });
    await settle();
    expect(result.current).toBe(first);

    apiMocks.getActiveAgentTasks.mockResolvedValueOnce({ agents: [{ ...running }] });
    act(() => websocketMocks.emit({ agent_task_id: 'a1' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACTIVE_AGENT_TASKS_REFRESH_MS);
    });
    await settle();
    expect(result.current).toBe(first);
  });

  it('treats a malformed response as no tasks and stops listening when it unmounts', async () => {
    apiMocks.getActiveAgentTasks.mockResolvedValue({ agents: 'nope' });
    const { result, unmount } = renderHook(() => useActiveAgentTasks());
    await settle();
    expect(result.current).toEqual([]);

    unmount();
    expect(websocketMocks.handlers).toHaveLength(0);
    expect(websocketMocks.connectHandlers).toHaveLength(0);
  });
});
