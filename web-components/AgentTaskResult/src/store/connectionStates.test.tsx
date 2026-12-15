// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WSEvent } from '../types';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const getActiveConnectionStates = vi.fn();
vi.mock('../services/api', () => ({
  isApiReady: () => true,
  getActiveConnectionStates: (...args: unknown[]) => getActiveConnectionStates(...args),
}));

const wsHandlers: Array<(event: WSEvent) => void> = [];
const connectHandlers: Array<() => void> = [];
vi.mock('../services/websocket', () => ({
  wsManager: {
    subscribe: (handler: (event: WSEvent) => void) => {
      wsHandlers.push(handler);
      return () => wsHandlers.splice(wsHandlers.indexOf(handler), 1);
    },
    onConnect: (handler: () => void) => {
      connectHandlers.push(handler);
      return () => connectHandlers.splice(connectHandlers.indexOf(handler), 1);
    },
  },
}));

import { resetConnectionStatesForTests, useConnectionState } from './connectionStates';

function Probe({ taskId }: { taskId: string }) {
  const conn = useConnectionState(taskId);
  return (
    <div data-testid="probe">
      {conn ? `${conn.state}|${conn.modelLabel}|${conn.fallbackModelLabel ?? ''}` : 'none'}
    </div>
  );
}

describe('useConnectionState', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetConnectionStatesForTests();
    getActiveConnectionStates.mockReset();
    getActiveConnectionStates.mockResolvedValue({ states: [] });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const probeText = () => container.querySelector('[data-testid="probe"]')?.textContent;
  const send = (event: Record<string, unknown>) => act(() => {
    wsHandlers.forEach(handler => handler(event as unknown as WSEvent));
  });

  it('tracks live reconnecting and cleared events per task', () => {
    act(() => root.render(<Probe taskId="task-1" />));
    expect(probeText()).toBe('none');

    send({
      event_type: 'agent_connection_state_updated',
      connection_task_id: 'task-1',
      state: 'reconnecting',
      model_label: 'Claude Sonnet 5.5',
      started_at_epoch_ms: 1000,
      attempt: 2,
      next_retry_at_epoch_ms: 9000,
      deadline_at_epoch_ms: 31000,
      fallback_model_label: 'Qwen 3 30B',
      reason: 'Connection error.',
    });
    expect(probeText()).toBe('reconnecting|Claude Sonnet 5.5|Qwen 3 30B');

    send({ event_type: 'agent_connection_state_cleared', connection_task_id: 'task-1' });
    expect(probeText()).toBe('none');
  });

  it('hydrates active states from the backend and clears on cancel', async () => {
    getActiveConnectionStates.mockResolvedValue({
      states: [
        {
          agent_task_id: 'task-2',
          state: 'waiting_for_model',
          model_label: 'Claude Sonnet 5.5',
          started_at_epoch_ms: 5000,
          attempt: 0,
          next_retry_at_epoch_ms: null,
          deadline_at_epoch_ms: null,
          fallback_model_label: null,
          reason: '',
        },
      ],
    });

    await act(async () => {
      root.render(<Probe taskId="task-2" />);
      await Promise.resolve();
    });
    expect(probeText()).toBe('waiting_for_model|Claude Sonnet 5.5|');

    send({ event_type: 'agent_task_canceled', agent_task_id: 'task-2' });
    expect(probeText()).toBe('none');
  });

  it('preserves a websocket update that arrived while a reload was in flight', async () => {
    let resolveReload!: (value: { states: unknown[] }) => void;
    getActiveConnectionStates.mockReturnValue(
      new Promise(resolve => {
        resolveReload = resolve;
      }),
    );

    act(() => root.render(<Probe taskId="task-3" />));

    send({
      event_type: 'agent_connection_state_updated',
      connection_task_id: 'task-3',
      state: 'reconnecting',
      model_label: 'GPT-5',
      started_at_epoch_ms: 2000,
      attempt: 1,
      next_retry_at_epoch_ms: 4000,
      deadline_at_epoch_ms: 32000,
      fallback_model_label: null,
      reason: 'Timeout',
    });

    await act(async () => {
      resolveReload({ states: [] });
      await Promise.resolve();
    });
    expect(probeText()).toBe('reconnecting|GPT-5|');
  });
});
