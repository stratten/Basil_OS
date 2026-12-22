// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayableAgentTask } from '../../types';

const mocks = vi.hoisted(() => ({
  archiveAgentTask: vi.fn(),
  deleteAgentTask: vi.fn(),
  closeWidget: vi.fn(),
  removeAgent: vi.fn(),
}));

vi.mock('../../services/api', () => ({
  archiveAgentTask: mocks.archiveAgentTask,
  deleteAgentTask: mocks.deleteAgentTask,
}));
vi.mock('../../services/bridge', () => ({ closeWidget: mocks.closeWidget }));
vi.mock('../../store/agentStore', () => ({ agentStore: { removeAgent: mocks.removeAgent } }));

import type { TaskRemovalControls } from '../../components/header/Header';
import { isRemovableStatus, useTaskRemoval } from './taskRemoval';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
let latest: TaskRemovalControls | undefined;
const onRemoved = vi.fn();

const task = (overrides: Partial<DisplayableAgentTask> = {}) =>
  ({ agentTaskId: 'turn-2', rootTaskId: 'root-1', status: 'completed', ...overrides }) as DisplayableAgentTask;

function Probe(props: { source: DisplayableAgentTask | null; allowed?: boolean; detachedWindow?: boolean }) {
  latest = useTaskRemoval({ source: props.source, allowed: props.allowed ?? true, detachedWindow: props.detachedWindow ?? false, onRemoved });
  return null;
}

function mount(props: Parameters<typeof Probe>[0]) {
  act(() => root.render(<Probe {...props} />));
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  mocks.archiveAgentTask.mockReset().mockResolvedValue({ success: true });
  mocks.deleteAgentTask.mockReset().mockResolvedValue({ success: true });
  mocks.closeWidget.mockReset();
  mocks.removeAgent.mockReset();
  onRemoved.mockReset();
  latest = undefined;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('isRemovableStatus', () => {
  it('is true only once the task has stopped, under both the store names and the stored names', () => {
    for (const status of ['completed', 'failed', 'canceled']) expect(isRemovableStatus(status)).toBe(true);
    for (const status of ['capturing', 'routing', 'processing', 'awaitingInput', 'awaiting_user_input', 'needs_clarification', 'paused']) {
      expect(isRemovableStatus(status)).toBe(false);
    }
    expect(isRemovableStatus('')).toBe(false);
    expect(isRemovableStatus(undefined)).toBe(false);
  });
});

describe('useTaskRemoval', () => {
  it('offers nothing while the surface does not allow it or no task is open', () => {
    mount({ source: task(), allowed: false });
    expect(latest).toBeUndefined();
    mount({ source: null });
    expect(latest).toBeUndefined();
  });

  it('archives the chain by its root, clears the selection, and leaves the window open outside a detached window', async () => {
    mount({ source: task() });
    expect(latest?.taskId).toBe('turn-2');
    act(() => latest?.onArchive());
    await flush();
    expect(mocks.archiveAgentTask).toHaveBeenCalledWith('root-1');
    expect(onRemoved).toHaveBeenCalledWith('root-1');
    expect(mocks.removeAgent).not.toHaveBeenCalled();
    expect(mocks.closeWidget).not.toHaveBeenCalled();
    expect(latest?.busy).toBe(false);
  });

  it('deletes the chain, forgets it from the live store, and closes a detached window', async () => {
    mount({ source: task(), detachedWindow: true });
    act(() => latest?.onDelete());
    await flush();
    expect(mocks.deleteAgentTask).toHaveBeenCalledWith('root-1');
    expect(mocks.removeAgent).toHaveBeenCalledWith('turn-2');
    expect(mocks.removeAgent).toHaveBeenCalledWith('root-1');
    expect(onRemoved).toHaveBeenCalledWith('root-1');
    expect(mocks.closeWidget).toHaveBeenCalledTimes(1);
  });

  it('uses the task itself as the root when it has none, and removes it from the store once', async () => {
    mount({ source: task({ agentTaskId: 'solo', rootTaskId: undefined }) });
    act(() => latest?.onDelete());
    await flush();
    expect(mocks.deleteAgentTask).toHaveBeenCalledWith('solo');
    expect(mocks.removeAgent).toHaveBeenCalledTimes(1);
  });

  it('keeps the task open and says why when the backend refuses, and clears the message on request', async () => {
    mocks.archiveAgentTask.mockRejectedValue(new Error('Stop the task before archiving it.'));
    mount({ source: task(), detachedWindow: true });
    act(() => latest?.onArchive());
    await flush();
    expect(latest?.error).toBe('Stop the task before archiving it.');
    expect(onRemoved).not.toHaveBeenCalled();
    expect(mocks.closeWidget).not.toHaveBeenCalled();
    act(() => latest?.onDismissError());
    expect(latest?.error).toBeNull();
  });

  it('falls back to a plain message when the failure carries none', async () => {
    mocks.deleteAgentTask.mockRejectedValue('boom');
    mount({ source: task() });
    act(() => latest?.onDelete());
    await flush();
    expect(latest?.error).toBe('Could not delete this task.');
    expect(mocks.removeAgent).not.toHaveBeenCalled();
  });
});
