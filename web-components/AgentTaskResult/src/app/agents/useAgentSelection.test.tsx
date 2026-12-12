// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hydrateAgentFromBackend } from './agentHydration';
import { useAgentSelection } from './useAgentSelection';
import { agentStore } from '../../store/agentStore';
import { notifyTaskRenamed } from '../../store/taskRename';
import type { DisplayableAgentTask } from '../../types';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('./agentHydration', () => ({
  hydrateAgentFromBackend: vi.fn(),
}));

const noOp = () => undefined;

function SelectionHarness({ onReady }: { onReady: (selectTask: (agentTaskId: string) => void) => void }) {
  const { handleViewAgentTask } = useAgentSelection({
    setViewedDetail: noOp,
    setSelectedScheduledAgentTaskId: noOp,
    setCreateScheduledMode: noOp,
    setScheduledListVersion: noOp,
    setPendingAgentTaskSelection: noOp,
    selectedAgent: null,
    viewedDetail: null,
  });

  useEffect(() => {
    onReady(handleViewAgentTask);
  }, [handleViewAgentTask, onReady]);

  return null;
}

describe('useAgentSelection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rehydrates an already-known live task when it is selected', () => {
    const agentTaskId = 'already-known-provider-task';
    agentStore.registerAgent(agentTaskId);
    agentStore.updateStatus(agentTaskId, 'processing');
    const container = document.createElement('div');
    const root = createRoot(container);
    let selectTask: ((taskId: string) => void) | undefined;

    try {
      act(() => {
        root.render(<SelectionHarness onReady={handler => { selectTask = handler; }} />);
      });

      expect(selectTask).toBeDefined();
      act(() => {
        selectTask?.(agentTaskId);
      });

      expect(hydrateAgentFromBackend).toHaveBeenCalledTimes(1);
      expect(hydrateAgentFromBackend).toHaveBeenCalledWith(agentTaskId);
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('opens a scheduled run that continues an open chain on that chain instead of as a second task', async () => {
    const rootId = 'chain-root';
    const turnId = 'chain-scheduled-turn';
    agentStore.registerAgent(rootId);
    agentStore.beginFollowUpTurn(turnId, rootId);
    agentStore.deselectAgent();
    const pendingSelections = vi.fn();
    const container = document.createElement('div');
    const root = createRoot(container);
    let selectTask: ((taskId: string) => Promise<void>) | undefined;

    function ChainHarness() {
      const { handleViewAgentTask } = useAgentSelection({
        setViewedDetail: noOp,
        setSelectedScheduledAgentTaskId: noOp,
        setCreateScheduledMode: noOp,
        setScheduledListVersion: noOp,
        setPendingAgentTaskSelection: pendingSelections,
        selectedAgent: null,
        viewedDetail: null,
      });

      useEffect(() => {
        selectTask = handleViewAgentTask;
      }, [handleViewAgentTask]);

      return null;
    }

    try {
      await act(async () => {
        root.render(<ChainHarness />);
      });

      await act(async () => {
        await selectTask?.(turnId);
      });

      expect(agentStore.getSelectedAgentId()).toBe(rootId);
      expect(agentStore.getAgent(turnId)).toBeUndefined();
      expect(hydrateAgentFromBackend).toHaveBeenCalledTimes(1);
      expect(hydrateAgentFromBackend).toHaveBeenCalledWith(rootId);
      // Nothing was opened as a new task, so there is no pending selection to wait for.
      expect(pendingSelections).toHaveBeenCalledWith(null);
      expect(pendingSelections).not.toHaveBeenCalledWith(expect.objectContaining({ agentTaskId: turnId }));
    } finally {
      act(() => {
        root.unmount();
        agentStore.removeAgent(rootId);
      });
      container.remove();
    }
  });

  it('keeps a new selection pending through a superseded hydration request', async () => {
    const agentTaskId = 'newly-selected-task';
    const pendingSelections = vi.fn();
    (hydrateAgentFromBackend as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce('superseded')
      .mockResolvedValueOnce('hydrated');
    const container = document.createElement('div');
    const root = createRoot(container);
    let selectTask: ((taskId: string) => Promise<void>) | undefined;

    function PendingSelectionHarness() {
      const { handleViewAgentTask } = useAgentSelection({
        setViewedDetail: noOp,
        setSelectedScheduledAgentTaskId: noOp,
        setCreateScheduledMode: noOp,
        setScheduledListVersion: noOp,
        setPendingAgentTaskSelection: pendingSelections,
        selectedAgent: null,
        viewedDetail: null,
      });

      useEffect(() => {
        selectTask = handleViewAgentTask;
      }, [handleViewAgentTask]);

      return null;
    }

    try {
      await act(async () => {
        root.render(<PendingSelectionHarness />);
      });

      await act(async () => {
        await selectTask?.(agentTaskId);
      });

      expect(hydrateAgentFromBackend).toHaveBeenNthCalledWith(1, agentTaskId);
      expect(hydrateAgentFromBackend).toHaveBeenNthCalledWith(2, agentTaskId);
      expect(agentStore.getSelectedAgentId()).toBe(agentTaskId);
      expect(pendingSelections).toHaveBeenCalledWith({ agentTaskId, epoch: 1 });
      expect(pendingSelections).toHaveBeenLastCalledWith(expect.any(Function));
    } finally {
      act(() => {
        root.unmount();
        agentStore.removeAgent(agentTaskId);
      });
      container.remove();
    }
  });
});

describe('useAgentSelection when the open finished task is renamed', () => {
  const opened = { agentTaskId: 'root-1', rootTaskId: 'root-1', taskTitle: 'Old name', agentTaskHistory: [] } as unknown as DisplayableAgentTask;

  function renameWith(current: DisplayableAgentTask | null, rename: { rootTaskId: string; title: string }): DisplayableAgentTask | null {
    let state = current;
    const setViewedDetail = vi.fn((update: unknown) => {
      state = typeof update === 'function' ? (update as (value: DisplayableAgentTask | null) => DisplayableAgentTask | null)(state) : (update as DisplayableAgentTask | null);
    });
    function Harness() {
      useAgentSelection({
        setViewedDetail: setViewedDetail as never,
        setSelectedScheduledAgentTaskId: noOp,
        setCreateScheduledMode: noOp,
        setScheduledListVersion: noOp,
        setPendingAgentTaskSelection: noOp,
        selectedAgent: null,
        viewedDetail: current,
      });
      return null;
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      act(() => { root.render(<Harness />); });
      act(() => { notifyTaskRenamed(rename); });
    } finally {
      act(() => root.unmount());
    }
    return state;
  }

  it('gives the open task its new title so the header follows the sidebar', () => {
    expect(renameWith(opened, { rootTaskId: 'root-1', title: 'New name' })?.taskTitle).toBe('New name');
  });

  it('leaves a different open task alone, and does nothing when no task is open', () => {
    expect(renameWith(opened, { rootTaskId: 'other', title: 'New name' })).toBe(opened);
    expect(renameWith(null, { rootTaskId: 'root-1', title: 'New name' })).toBeNull();
  });

  it('keeps the very same object when the title is already the new one', () => {
    expect(renameWith(opened, { rootTaskId: 'root-1', title: 'Old name' })).toBe(opened);
  });
});
