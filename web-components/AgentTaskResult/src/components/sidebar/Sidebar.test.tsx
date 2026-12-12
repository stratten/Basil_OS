// @vitest-environment jsdom
import { act, memo } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentState } from '../../types';
import { createAgentState } from '../../store/agentStore/stateFactory';
import type { AgentTaskRowProps } from './AgentTaskRow';
import Sidebar, { isLiveAgentTaskStatus } from './Sidebar';
import { openDetachedAgentTask } from '../../services/bridge';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { listAgentTasks, getAgentTaskDetail, deleteAgentTask, archiveAgentTask, unarchiveAgentTask, searchAgentTasks, listScheduledAgentTasks, deleteScheduledAgentTask, updateScheduledAgentTask, runScheduledAgentTaskNow } = vi.hoisted(() => ({
  listAgentTasks: vi.fn(),
  getAgentTaskDetail: vi.fn(),
  deleteAgentTask: vi.fn(),
  archiveAgentTask: vi.fn(),
  unarchiveAgentTask: vi.fn(),
  searchAgentTasks: vi.fn(),
  listScheduledAgentTasks: vi.fn(),
  deleteScheduledAgentTask: vi.fn(),
  updateScheduledAgentTask: vi.fn(),
  runScheduledAgentTaskNow: vi.fn(),
}));

// Mutable holder so individual tests can control the agent list returned by
// useAllAgents() across re-renders without re-declaring the module mock.
const { allAgentsRef, getAgentMock, stableSelectAgent, callOrder } = vi.hoisted(() => ({
  callOrder: [] as string[],
  allAgentsRef: { current: [] as AgentState[] },
  getAgentMock: vi.fn((_id: string) => undefined as AgentState | undefined),
  // Must be a single stable reference -- unlike the real useSelectAgent()
  // (which wraps in useCallback), a plain `() => () => {}` mock would hand
  // back a brand-new closure on every render, poisoning every row's
  // onSelect prop identity and defeating the very memoization this file
  // tests for.
  stableSelectAgent: () => {},
}));

vi.mock('../../services/api', () => ({
  archiveAgentTask,
  unarchiveAgentTask,
  searchAgentTasks,
  deleteAgentTask,
  getAgentTaskDetail,
  isApiReady: () => true,
  listAgentTasks,
  listScheduledAgentTasks,
  deleteScheduledAgentTask,
  updateScheduledAgentTask,
  runScheduledAgentTaskNow,
}));

vi.mock('../../store/agentStore', () => ({
  useAllAgents: () => allAgentsRef.current,
  useSelectAgent: () => stableSelectAgent,
  agentStore: {
    getSelectedAgentId: () => undefined,
    getAgent: (id: string) => getAgentMock(id),
    removeAgent: vi.fn(),
    consumePendingFollowUpParent: () => {
      callOrder.push('consumePendingFollowUpParent');
      return null;
    },
  },
}));

// The live event feed, which a test drives by hand with sendSocketEvent.
const { socketHandlers } = vi.hoisted(() => ({ socketHandlers: new Set<(event: Record<string, unknown>) => void>() }));
const sendSocketEvent = (event: Record<string, unknown>) => socketHandlers.forEach(handler => handler(event));
vi.mock('../../services/websocket', () => ({
  wsManager: {
    subscribe: (handler: (event: Record<string, unknown>) => void) => {
      socketHandlers.add(handler);
      return () => { socketHandlers.delete(handler); };
    },
    onConnect: () => () => {},
  },
}));

vi.mock('../../services/bridge', () => ({
  openDetachedAgentTask: vi.fn(),
  startNewAgentTaskCapture: () => {
    callOrder.push('startNewAgentTaskCapture');
  },
}));

// Wraps the *real* AgentTaskRow (still rendering its actual markup, so the
// other tests in this file keep working unchanged) in an outer memo()
// component that records a render per row id. Because the wrapper is itself
// memoized with the same shallow-prop-equality semantics as the production
// component, it bails out under exactly the same conditions the real
// AgentTaskRow would -- making its render count a faithful proxy for
// whether Sidebar's memoization fix is actually preventing re-renders.
const { agentTaskRowRenderCounts } = vi.hoisted(() => ({
  agentTaskRowRenderCounts: new Map<string, number>(),
}));

vi.mock('./AgentTaskRow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./AgentTaskRow')>();
  const RealAgentTaskRow = actual.AgentTaskRow;
  function TrackedAgentTaskRow(props: AgentTaskRowProps) {
    agentTaskRowRenderCounts.set(props.id, (agentTaskRowRenderCounts.get(props.id) ?? 0) + 1);
    return <RealAgentTaskRow {...props} />;
  }
  return { ...actual, AgentTaskRow: memo(TrackedAgentTaskRow) };
});

function collapsedSidebarMarkup(): string {
  return renderToStaticMarkup(
    <Sidebar
      isExpanded={false}
      canLoadData={false}
      onToggle={() => {}}
      onViewHistoricalAgentTask={() => {}}
      onViewAgentTask={() => {}}
      onViewScheduledAgentTask={() => {}}
      onCreateScheduledAgentTask={() => {}}
    />,
  );
}

describe('Sidebar', () => {
  beforeEach(() => {
    allAgentsRef.current = [];
    getAgentMock.mockReset();
    getAgentMock.mockImplementation(() => undefined);
    agentTaskRowRenderCounts.clear();
    deleteAgentTask.mockReset();
    deleteAgentTask.mockResolvedValue({ success: true });
    archiveAgentTask.mockReset();
    archiveAgentTask.mockResolvedValue({ success: true });
    unarchiveAgentTask.mockReset();
    unarchiveAgentTask.mockResolvedValue({ success: true });
    listAgentTasks.mockReset();
    searchAgentTasks.mockReset();
    listScheduledAgentTasks.mockReset();
    deleteScheduledAgentTask.mockReset();
    updateScheduledAgentTask.mockReset();
    runScheduledAgentTaskNow.mockReset();
    deleteScheduledAgentTask.mockResolvedValue({ success: true });
  });

  it('routes every nonterminal backend task status through live hydration', () => {
    expect(isLiveAgentTaskStatus('capturing')).toBe(true);
    expect(isLiveAgentTaskStatus('routing')).toBe(true);
    expect(isLiveAgentTaskStatus('processing')).toBe(true);
    expect(isLiveAgentTaskStatus('awaiting_user_input')).toBe(true);
    expect(isLiveAgentTaskStatus('needs_clarification')).toBe(true);
    expect(isLiveAgentTaskStatus('completed')).toBe(false);
    expect(isLiveAgentTaskStatus('failed')).toBe(false);
    expect(isLiveAgentTaskStatus('canceled')).toBe(false);
  });

  it('opens a live history row through the task hydrator instead of historical detail', async () => {
    listAgentTasks.mockResolvedValue({
      agentTasks: [{
        id: 'pending-provider-task',
        original_prompt: 'Run the provider fixture',
        timestamp: '2026-08-12T19:00:00.000Z',
        status: 'processing',
        result_preview: '',
        file_count: 0,
        follow_up_count: 0,
      }],
      total_count: 1,
      has_more: false,
    });
    const onViewAgentTask = vi.fn();
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <Sidebar
            isExpanded
            canLoadData
            onToggle={() => {}}
            onViewHistoricalAgentTask={() => {}}
            onViewAgentTask={onViewAgentTask}
            onViewScheduledAgentTask={() => {}}
            onCreateScheduledAgentTask={() => {}}
          />,
        );
      });

      await vi.waitFor(() => {
        expect(container.querySelector('.sidebar-row')).not.toBeNull();
      });
      act(() => {
        container.querySelector<HTMLElement>('.sidebar-row > div')?.click();
      });

      expect(onViewAgentTask).toHaveBeenCalledWith('pending-provider-task');
      expect(getAgentTaskDetail).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('drops an abandoned follow-up parent before it starts a brand-new request', async () => {
    callOrder.length = 0;
    listAgentTasks.mockResolvedValue({ agentTasks: [], total_count: 0, has_more: false });
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <Sidebar
            isExpanded
            canLoadData
            onToggle={() => {}}
            onViewHistoricalAgentTask={() => {}}
            onViewAgentTask={() => {}}
            onViewScheduledAgentTask={() => {}}
            onCreateScheduledAgentTask={() => {}}
          />,
        );
      });
      act(() => {
        container.querySelector<HTMLButtonElement>('button[title="Start new agent"]')?.click();
      });

      expect(callOrder).toEqual(['consumePendingFollowUpParent', 'startNewAgentTaskCapture']);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('always renders the bundled sidebar symbol', () => {
    const markup = collapsedSidebarMarkup();
    expect(markup).toContain('sidebar-toggle-symbol');
    expect(markup).toContain('mask-image');
  });

  it('keeps loaded history mounted and focus-isolated while collapsed', async () => {
    listAgentTasks.mockResolvedValue({
      agentTasks: [{
        id: 'history-task',
        original_prompt: 'Loaded history',
        timestamp: '2026-08-12T19:00:00.000Z',
        status: 'completed',
        result_preview: 'Done',
        file_count: 0,
        follow_up_count: 0,
      }],
      total_count: 1,
      has_more: false,
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    const props = {
      canLoadData: true,
      onToggle: () => {},
      onViewHistoricalAgentTask: () => {},
      onViewAgentTask: () => {},
      onViewScheduledAgentTask: () => {},
      onCreateScheduledAgentTask: () => {},
    };

    try {
      await act(async () => {
        root.render(<Sidebar {...props} isExpanded />);
      });
      await vi.waitFor(() => expect(container.querySelector('.sidebar-row')).not.toBeNull());
      const fetchCount = listAgentTasks.mock.calls.length;

      await act(async () => {
        root.render(<Sidebar {...props} isExpanded={false} />);
      });

      expect(container.querySelector('.sidebar-row')).not.toBeNull();
      expect(container.querySelector('.sidebar-content-layer--expanded')?.hasAttribute('inert')).toBe(true);
      expect(listAgentTasks).toHaveBeenCalledTimes(fetchCount);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('starts folded with a dot for each task from the last day, loaded without ever opening the list', async () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
    const historyTask = (id: string, prompt: string, timestamp: string) => ({
      id,
      original_prompt: prompt,
      timestamp,
      status: 'completed',
      result_preview: 'Done',
      file_count: 0,
      follow_up_count: 0,
    });
    listAgentTasks.mockResolvedValue({
      agentTasks: [
        historyTask('recent-task', 'Recent finished task', hoursAgo(3)),
        historyTask('old-task', 'Old finished task', hoursAgo(90)),
      ],
      total_count: 2,
      has_more: false,
    });
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <Sidebar
            canLoadData
            isExpanded={false}
            onToggle={() => {}}
            onViewHistoricalAgentTask={() => {}}
            onViewAgentTask={() => {}}
            onViewScheduledAgentTask={() => {}}
            onCreateScheduledAgentTask={() => {}}
          />,
        );
      });
      await vi.waitFor(() => expect(container.querySelector('.collapsed-task-dot')).not.toBeNull());

      const dots = Array.from(container.querySelectorAll<HTMLButtonElement>('.collapsed-task-dot'));
      expect(dots.map(dot => dot.getAttribute('aria-label'))).toEqual(['Recent finished task. Finished']);
      expect(container.querySelector('.sidebar-content-layer--collapsed')?.contains(dots[0])).toBe(true);
      expect(listAgentTasks).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  describe('opening the collapsed sidebar from anywhere on the strip', () => {
    async function mountSidebar(isExpanded: boolean, onToggle: () => void, onViewHistoricalAgentTask: () => void = () => {}) {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      await act(async () => {
        root.render(
          <Sidebar
            canLoadData
            isExpanded={isExpanded}
            onToggle={onToggle}
            onViewHistoricalAgentTask={onViewHistoricalAgentTask}
            onViewAgentTask={() => {}}
            onViewScheduledAgentTask={() => {}}
            onCreateScheduledAgentTask={() => {}}
          />,
        );
      });
      return { container, unmount: async () => { await act(async () => root.unmount()); container.remove(); } };
    }
    const press = (element: Element | null) => act(() => { element?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    it('opens on a press in the empty part of the strip', async () => {
      const onToggle = vi.fn();
      const { container, unmount } = await mountSidebar(false, onToggle);
      try {
        press(container.querySelector('.sidebar-content-layer--collapsed'));
        expect(onToggle).toHaveBeenCalledTimes(1);
      } finally {
        await unmount();
      }
    });

    it('opens once, not twice, when the toggle button itself is pressed', async () => {
      const onToggle = vi.fn();
      const { container, unmount } = await mountSidebar(false, onToggle);
      try {
        press(container.querySelector('.sidebar-content-layer--collapsed .sidebar-toggle-btn'));
        expect(onToggle).toHaveBeenCalledTimes(1);
      } finally {
        await unmount();
      }
    });

    it('opens the task for a pressed dot without also widening the strip', async () => {
      listAgentTasks.mockResolvedValue({
        agentTasks: [{
          id: 'recent-task',
          original_prompt: 'Recent finished task',
          timestamp: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
          status: 'completed',
          result_preview: 'Done',
          file_count: 0,
          follow_up_count: 0,
        }],
        total_count: 1,
        has_more: false,
      });
      const onToggle = vi.fn();
      const { container, unmount } = await mountSidebar(false, onToggle);
      try {
        await vi.waitFor(() => expect(container.querySelector('.collapsed-task-dot')).not.toBeNull());
        press(container.querySelector('.collapsed-task-dot'));
        expect(onToggle).not.toHaveBeenCalled();
      } finally {
        await unmount();
      }
    });

    it('does not fold the open list when its empty area is pressed', async () => {
      const onToggle = vi.fn();
      const { container, unmount } = await mountSidebar(true, onToggle);
      try {
        press(container.querySelector('.sidebar-content-layer--expanded'));
        press(container.querySelector('.sidebar-content-layer--collapsed'));
        expect(onToggle).not.toHaveBeenCalled();
        press(container.querySelector('.sidebar-content-layer--expanded button[title="Hide task history"]'));
        expect(onToggle).toHaveBeenCalledTimes(1);
      } finally {
        await unmount();
      }
    });
  });

  describe('double-clicking and right-clicking a dot on the folded strip', () => {
    async function mountFolded(onToggle: () => void = () => {}) {
      vi.mocked(openDetachedAgentTask).mockClear();
      listAgentTasks.mockResolvedValue({
        agentTasks: [{
          id: 'recent-task',
          original_prompt: 'Recent finished task',
          timestamp: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
          status: 'completed',
          result_preview: 'Done',
          file_count: 0,
          follow_up_count: 0,
        }],
        total_count: 1,
        has_more: false,
      });
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      await act(async () => {
        root.render(
          <Sidebar
            canLoadData
            isExpanded={false}
            onToggle={onToggle}
            onViewHistoricalAgentTask={() => {}}
            onViewAgentTask={() => {}}
            onViewScheduledAgentTask={() => {}}
            onCreateScheduledAgentTask={() => {}}
          />,
        );
      });
      await vi.waitFor(() => expect(container.querySelector('.collapsed-task-dot')).not.toBeNull());
      return { container, unmount: async () => { await act(async () => root.unmount()); container.remove(); } };
    }
    const dot = (container: HTMLElement) => container.querySelector<HTMLElement>('.collapsed-task-dot')!;
    const rightClick = (element: Element) => act(() => {
      element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 14, clientY: 60 }));
    });
    const menuItem = (container: HTMLElement, label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('.context-menu-item'))
      .find(button => button.textContent?.includes(label));

    it('opens the task in its own window on a double-click, without widening the strip', async () => {
      const onToggle = vi.fn();
      const { container, unmount } = await mountFolded(onToggle);
      try {
        act(() => { dot(container).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
        expect(openDetachedAgentTask).toHaveBeenCalledTimes(1);
        expect(openDetachedAgentTask).toHaveBeenCalledWith('recent-task');
        expect(onToggle).not.toHaveBeenCalled();
      } finally {
        await unmount();
      }
    });

    it('offers the same four actions as the open list, in a menu that is not inside the inert open-list layer', async () => {
      const { container, unmount } = await mountFolded();
      try {
        rightClick(dot(container));
        const menu = container.querySelector<HTMLElement>('.context-menu');
        expect(menu).not.toBeNull();
        expect(menu?.closest('.sidebar-content-layer')).toBeNull();
        expect(menu?.closest('[inert]')).toBeNull();
        expect(Array.from(menu!.querySelectorAll('.context-menu-item')).map(item => item.textContent)).toEqual([
          'Open in separate window',
          'Rename',
          'Archive',
          'Delete',
        ]);
        expect(menu?.style.left).toBe('14px');
        expect(menu?.style.top).toBe('60px');
      } finally {
        await unmount();
      }
    });

    it('opens the task in its own window from the menu and closes the menu', async () => {
      const { container, unmount } = await mountFolded();
      try {
        rightClick(dot(container));
        act(() => { menuItem(container, 'Open in separate window')?.click(); });
        expect(openDetachedAgentTask).toHaveBeenCalledWith('recent-task');
        expect(container.querySelector('.context-menu')).toBeNull();
      } finally {
        await unmount();
      }
    });

    it('archives from the menu and leaves the strip folded', async () => {
      const onToggle = vi.fn();
      const { container, unmount } = await mountFolded(onToggle);
      try {
        rightClick(dot(container));
        await act(async () => { menuItem(container, 'Archive')?.click(); });
        expect(archiveAgentTask).toHaveBeenCalledWith('recent-task');
        expect(onToggle).not.toHaveBeenCalled();
        expect(container.querySelector('.collapsed-task-dot')).toBeNull();
      } finally {
        await unmount();
      }
    });

    it('opens the list for Rename, so the title field is on screen, and for Delete, so the question is', async () => {
      const onToggle = vi.fn();
      const { container, unmount } = await mountFolded(onToggle);
      try {
        rightClick(dot(container));
        act(() => { menuItem(container, 'Rename')?.click(); });
        expect(onToggle).toHaveBeenCalledTimes(1);
        expect(container.querySelector('.agent-task-row__title input')).not.toBeNull();
        expect(container.querySelector('.context-menu')).toBeNull();

        onToggle.mockClear();
        rightClick(dot(container));
        act(() => { menuItem(container, 'Delete')?.click(); });
        expect(onToggle).toHaveBeenCalledTimes(1);
        expect(container.querySelector('.sidebar-row--confirm-delete')).not.toBeNull();
      } finally {
        await unmount();
      }
    });

    it('does not fold or open anything else when the list is already open and Rename is chosen', async () => {
      const onToggle = vi.fn();
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      listAgentTasks.mockResolvedValue({
        agentTasks: [{ id: 'recent-task', original_prompt: 'Recent finished task', timestamp: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(), status: 'completed', result_preview: 'Done', file_count: 0, follow_up_count: 0 }],
        total_count: 1,
        has_more: false,
      });
      try {
        await act(async () => {
          root.render(
            <Sidebar
              canLoadData
              isExpanded
              onToggle={onToggle}
              onViewHistoricalAgentTask={() => {}}
              onViewAgentTask={() => {}}
              onViewScheduledAgentTask={() => {}}
              onCreateScheduledAgentTask={() => {}}
            />,
          );
        });
        await vi.waitFor(() => expect(container.querySelector('.sidebar-row')).not.toBeNull());
        rightClick(container.querySelector('.sidebar-row')!);
        act(() => { menuItem(container, 'Rename')?.click(); });
        expect(onToggle).not.toHaveBeenCalled();
        expect(container.querySelector('.agent-task-row__title input')).not.toBeNull();
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  });

  it('re-renders only the row for the agent whose fields actually changed (Package 3 regression)', async () => {
    listAgentTasks.mockResolvedValue({ agentTasks: [], total_count: 0, has_more: false });

    const agentA: AgentState = {
      ...createAgentState('agent-a', 'Summarize the report'),
      status: 'processing',
      currentStep: 'Reading source documents',
    };
    const agentB: AgentState = {
      ...createAgentState('agent-b', 'Draft the follow-up email'),
      status: 'processing',
      currentStep: 'Drafting',
    };
    allAgentsRef.current = [agentA, agentB];
    getAgentMock.mockImplementation((id: string) => allAgentsRef.current.find(a => a.agentTaskId === id));

    const container = document.createElement('div');
    const root = createRoot(container);
    const props = {
      isExpanded: false,
      canLoadData: false,
      onToggle: () => {},
      onViewHistoricalAgentTask: () => {},
      onViewAgentTask: () => {},
      onViewScheduledAgentTask: () => {},
      onCreateScheduledAgentTask: () => {},
    };

    try {
      await act(async () => {
        root.render(<Sidebar {...props} />);
      });

      expect(agentTaskRowRenderCounts.get('agent-a')).toBe(1);
      expect(agentTaskRowRenderCounts.get('agent-b')).toBe(1);

      // Mutate only agent-a's own currentStep, then force Sidebar to
      // re-render (a fresh allAgents array reference simulates the
      // agentStore's real update-notify cycle). agent-b's own object is
      // untouched, so its derived row props stay value-equal.
      allAgentsRef.current = [
        { ...agentA, currentStep: 'Generating summary' },
        agentB,
      ];
      await act(async () => {
        root.render(<Sidebar {...props} onToggle={() => {}} />);
      });

      expect(agentTaskRowRenderCounts.get('agent-a')).toBe(2);
      expect(agentTaskRowRenderCounts.get('agent-b')).toBe(1);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('shows an inline delete confirmation (no modal backdrop) for a history row requested via the context menu, and deletes on confirm', async () => {
    listAgentTasks.mockResolvedValue({
      agentTasks: [{
        id: 'history-task-1',
        original_prompt: 'Summarize the quarterly report',
        timestamp: '2026-08-12T19:00:00.000Z',
        status: 'completed',
        result_preview: 'Done',
        file_count: 0,
        follow_up_count: 0,
      }],
      total_count: 1,
      has_more: false,
    });
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <Sidebar
            isExpanded
            canLoadData
            onToggle={() => {}}
            onViewHistoricalAgentTask={() => {}}
            onViewAgentTask={() => {}}
            onViewScheduledAgentTask={() => {}}
            onCreateScheduledAgentTask={() => {}}
          />,
        );
      });
      await vi.waitFor(() => {
        expect(container.querySelector('.sidebar-row')).not.toBeNull();
      });

      const row = container.querySelector<HTMLElement>('.sidebar-row');
      act(() => {
        row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      });
      await vi.waitFor(() => {
        expect(container.querySelector('.context-menu')).not.toBeNull();
      });

      act(() => {
        container.querySelector<HTMLButtonElement>('.context-menu-item.danger')?.click();
      });

      expect(container.querySelector('.sidebar-row--confirm-delete')).not.toBeNull();
      // The confirmation row carries the item's key, so the list animation follows it and fades it when the deletion completes.
      expect(container.querySelector('.sidebar-row--confirm-delete')?.getAttribute('data-flip-key')).toBe('history-task-1');
      expect(container.querySelector('.overlay-backdrop')).toBeNull();
      expect(document.body.querySelector('.overlay-backdrop')).toBeNull();

      await act(async () => {
        container.querySelector<HTMLButtonElement>('.inline-delete-confirm__btn--danger')?.click();
      });

      expect(deleteAgentTask).toHaveBeenCalledWith('history-task-1');
      expect(container.querySelector('.sidebar-row--confirm-delete')).toBeNull();
      expect(container.querySelector('.sidebar-row')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('removes the rows of chains that an agent deleted, reloads the list, and leaves other rows alone', async () => {
    const task = (id: string) => ({ id, original_prompt: `Task ${id}`, timestamp: '2026-08-12T19:00:00.000Z', status: 'completed', result_preview: 'Done', file_count: 0, follow_up_count: 0 });
    listAgentTasks.mockResolvedValue({ agentTasks: [task('keep-1'), task('gone-1')], total_count: 2, has_more: false });
    const container = document.createElement('div');
    const root = createRoot(container);
    const onAgentTaskDeleted = vi.fn();

    try {
      await act(async () => {
        root.render(
          <Sidebar isExpanded canLoadData onToggle={() => {}} onAgentTaskDeleted={onAgentTaskDeleted} onViewHistoricalAgentTask={() => {}} onViewAgentTask={() => {}} onViewScheduledAgentTask={() => {}} onCreateScheduledAgentTask={() => {}} />,
        );
      });
      await vi.waitFor(() => expect(container.querySelectorAll('.sidebar-row')).toHaveLength(2));

      listAgentTasks.mockResolvedValue({ agentTasks: [task('keep-1')], total_count: 1, has_more: false });
      const callsBefore = listAgentTasks.mock.calls.length;
      await act(async () => { sendSocketEvent({ event_type: 'agent_tasks_changed', action: 'delete', root_task_ids: ['gone-1'], task_ids: ['gone-1'] }); });

      expect(Array.from(container.querySelectorAll('.sidebar-row[data-flip-key]'), row => row.getAttribute('data-flip-key'))).toEqual(['keep-1']);
      expect(onAgentTaskDeleted).toHaveBeenCalledWith('gone-1');
      expect(onAgentTaskDeleted).not.toHaveBeenCalledWith('keep-1');
      await vi.waitFor(() => expect(listAgentTasks.mock.calls.length).toBeGreaterThan(callsBefore));
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('moves archived chains out of the Tasks list when an agent archives them, and ignores events that name nothing', async () => {
    const task = (id: string) => ({ id, original_prompt: `Task ${id}`, timestamp: '2026-08-12T19:00:00.000Z', status: 'completed', result_preview: 'Done', file_count: 0, follow_up_count: 0 });
    listAgentTasks.mockResolvedValue({ agentTasks: [task('keep-1'), task('old-1')], total_count: 2, has_more: false });
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <Sidebar isExpanded canLoadData onToggle={() => {}} onViewHistoricalAgentTask={() => {}} onViewAgentTask={() => {}} onViewScheduledAgentTask={() => {}} onCreateScheduledAgentTask={() => {}} />,
        );
      });
      await vi.waitFor(() => expect(container.querySelectorAll('.sidebar-row')).toHaveLength(2));

      await act(async () => { sendSocketEvent({ event_type: 'agent_tasks_changed', action: 'archive', root_task_ids: [], task_ids: [] }); });
      expect(container.querySelectorAll('.sidebar-row')).toHaveLength(2);

      listAgentTasks.mockResolvedValue({ agentTasks: [task('keep-1')], total_count: 1, has_more: false });
      await act(async () => { sendSocketEvent({ event_type: 'agent_tasks_changed', action: 'archive', root_task_ids: ['old-1'], task_ids: ['old-1'] }); });
      expect(Array.from(container.querySelectorAll('.sidebar-row[data-flip-key]'), row => row.getAttribute('data-flip-key'))).toEqual(['keep-1']);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('marks schedules active or inactive and confirms before deleting one', async () => {
    listAgentTasks.mockResolvedValue({ agentTasks: [], total_count: 0, has_more: false });
    const schedule = (id: string, title: string, is_active: boolean) => ({
      id,
      title,
      agent_task_text: 'Do the thing',
      schedule_type: 'recurring',
      schedule_config: {},
      timezone: 'UTC',
      is_active,
      source_type: 'manual',
      reference_paths: [],
      created_at: '2026-10-01T00:00:00Z',
      updated_at: '2026-10-01T00:00:00Z',
      run_count: 0,
      next_run_at: is_active ? '2026-10-29T13:00:00Z' : null,
    });
    listScheduledAgentTasks.mockResolvedValue({
      agent_tasks: [schedule('sched-live', 'Live schedule', true), schedule('sched-off', 'Stopped schedule', false)],
    });
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <Sidebar
            isExpanded
            canLoadData
            onToggle={() => {}}
            onViewHistoricalAgentTask={() => {}}
            onViewAgentTask={() => {}}
            onViewScheduledAgentTask={() => {}}
            onCreateScheduledAgentTask={() => {}}
          />,
        );
      });
      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[title="View scheduled tasks"]')?.click();
      });
      await vi.waitFor(() => {
        expect(container.querySelectorAll('.sidebar-row').length).toBe(2);
      });

      expect(container.querySelectorAll('.agent-task-row__schedule-dot.is-active').length).toBe(1);
      expect(container.querySelectorAll('.agent-task-row__schedule-dot.is-inactive').length).toBe(1);
      expect(container.textContent).toContain('Inactive • Recurring');

      expect(container.querySelector('.agent-task-row__trash')).toBeNull();
      const row = container.querySelector<HTMLElement>('.sidebar-row');
      act(() => {
        row?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      await vi.waitFor(() => {
        expect(container.querySelector('.agent-task-row__trash')).not.toBeNull();
      });
      act(() => {
        container.querySelector<HTMLButtonElement>('.agent-task-row__trash')?.click();
      });

      expect(deleteScheduledAgentTask).not.toHaveBeenCalled();
      expect(container.querySelector('.sidebar-row--confirm-delete')?.textContent).toContain('Delete this schedule?');

      await act(async () => {
        container.querySelector<HTMLButtonElement>('.inline-delete-confirm__btn--danger')?.click();
      });
      expect(deleteScheduledAgentTask).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  describe('activating, deactivating and running a schedule from its row', () => {
    const schedule = (id: string, title: string, is_active: boolean) => ({
      id,
      title,
      agent_task_text: 'Do the thing',
      schedule_type: 'recurring',
      schedule_config: {},
      timezone: 'UTC',
      is_active,
      source_type: 'manual',
      reference_paths: [],
      created_at: '2026-10-01T00:00:00Z',
      updated_at: '2026-10-01T00:00:00Z',
      run_count: 0,
      next_run_at: is_active ? '2026-10-29T13:00:00Z' : null,
    });

    async function openScheduled(root: ReturnType<typeof createRoot>, container: HTMLElement, onScheduledUpdated?: (id: string) => void) {
      await act(async () => {
        root.render(
          <Sidebar
            isExpanded
            canLoadData
            onToggle={() => {}}
            onViewHistoricalAgentTask={() => {}}
            onViewAgentTask={() => {}}
            onViewScheduledAgentTask={() => {}}
            onCreateScheduledAgentTask={() => {}}
            onScheduledUpdated={onScheduledUpdated}
          />,
        );
      });
      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[title="View scheduled tasks"]')?.click();
      });
      await vi.waitFor(() => {
        expect(container.querySelectorAll('.sidebar-row').length).toBe(1);
      });
      await vi.waitFor(() => {
        expect(container.querySelector('.agent-task-row__schedule-dot-btn')).not.toBeNull();
      });
    }

    function hoverRow(container: HTMLElement) {
      act(() => {
        container.querySelector<HTMLElement>('.sidebar-row')?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
    }

    it('deactivates an active schedule and tells the parent so an open schedule view refreshes', async () => {
      listAgentTasks.mockResolvedValue({ agentTasks: [], total_count: 0, has_more: false });
      listScheduledAgentTasks.mockResolvedValue({ agent_tasks: [schedule('sched-live', 'Live schedule', true)] });
      updateScheduledAgentTask.mockResolvedValue(schedule('sched-live', 'Live schedule', false));
      const onScheduledUpdated = vi.fn();
      const container = document.createElement('div');
      const root = createRoot(container);
      try {
        await openScheduled(root, container, onScheduledUpdated);
        await act(async () => {
          container.querySelector<HTMLButtonElement>('.agent-task-row__schedule-dot-btn')?.click();
        });
        expect(updateScheduledAgentTask).toHaveBeenCalledWith('sched-live', { is_active: false });
        expect(onScheduledUpdated).toHaveBeenCalledWith('sched-live');
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });

    it('reloads its own list when no parent callback is given, then shows the new state', async () => {
      listAgentTasks.mockResolvedValue({ agentTasks: [], total_count: 0, has_more: false });
      listScheduledAgentTasks.mockResolvedValueOnce({ agent_tasks: [schedule('sched-off', 'Stopped schedule', false)] });
      updateScheduledAgentTask.mockResolvedValue(schedule('sched-off', 'Stopped schedule', true));
      const container = document.createElement('div');
      const root = createRoot(container);
      try {
        await openScheduled(root, container);
        listScheduledAgentTasks.mockResolvedValue({ agent_tasks: [schedule('sched-off', 'Stopped schedule', true)] });
        await act(async () => {
          container.querySelector<HTMLButtonElement>('.agent-task-row__schedule-dot-btn')?.click();
        });
        expect(updateScheduledAgentTask).toHaveBeenCalledWith('sched-off', { is_active: true });
        await vi.waitFor(() => {
          expect(container.querySelectorAll('.agent-task-row__schedule-dot.is-active').length).toBe(1);
        });
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });

    it('leaves the row as it was and logs when the update fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      listAgentTasks.mockResolvedValue({ agentTasks: [], total_count: 0, has_more: false });
      listScheduledAgentTasks.mockResolvedValue({ agent_tasks: [schedule('sched-live', 'Live schedule', true)] });
      updateScheduledAgentTask.mockRejectedValue(new Error('offline'));
      const onScheduledUpdated = vi.fn();
      const container = document.createElement('div');
      const root = createRoot(container);
      try {
        await openScheduled(root, container, onScheduledUpdated);
        await act(async () => {
          container.querySelector<HTMLButtonElement>('.agent-task-row__schedule-dot-btn')?.click();
        });
        expect(onScheduledUpdated).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalled();
        expect(container.querySelectorAll('.agent-task-row__schedule-dot.is-active').length).toBe(1);
      } finally {
        error.mockRestore();
        await act(async () => root.unmount());
        container.remove();
      }
    });

    it('runs a deactivated schedule now without activating it', async () => {
      listAgentTasks.mockResolvedValue({ agentTasks: [], total_count: 0, has_more: false });
      listScheduledAgentTasks.mockResolvedValue({ agent_tasks: [schedule('sched-off', 'Stopped schedule', false)] });
      runScheduledAgentTaskNow.mockResolvedValue({ success: true, run_id: 'run-1' });
      const container = document.createElement('div');
      const root = createRoot(container);
      try {
        await openScheduled(root, container);
        hoverRow(container);
        await act(async () => {
          container.querySelector<HTMLButtonElement>('.agent-schedule-run-btn')?.click();
        });
        expect(runScheduledAgentTaskNow).toHaveBeenCalledTimes(1);
        expect(runScheduledAgentTaskNow).toHaveBeenCalledWith('sched-off');
        expect(updateScheduledAgentTask).not.toHaveBeenCalled();
        expect(container.querySelector('[role="status"]')?.textContent).toBe('Run started');
        expect(container.querySelectorAll('.agent-task-row__schedule-dot.is-inactive').length).toBe(1);
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });

    it('shows the backend reason on the row when a run does not start, instead of reporting success', async () => {
      listAgentTasks.mockResolvedValue({ agentTasks: [], total_count: 0, has_more: false });
      listScheduledAgentTasks.mockResolvedValue({ agent_tasks: [schedule('sched-live', 'Live schedule', true)] });
      runScheduledAgentTaskNow.mockResolvedValue({ success: false, error: 'Scheduled task not found' });
      const container = document.createElement('div');
      const root = createRoot(container);
      try {
        await openScheduled(root, container);
        hoverRow(container);
        await act(async () => {
          container.querySelector<HTMLButtonElement>('.agent-schedule-run-btn')?.click();
        });
        expect(container.querySelector('[role="status"]')?.textContent).toBe('Scheduled task not found');
        expect(container.textContent).not.toContain('Run started');
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });

    it('shows a plain message when the request itself fails', async () => {
      listAgentTasks.mockResolvedValue({ agentTasks: [], total_count: 0, has_more: false });
      listScheduledAgentTasks.mockResolvedValue({ agent_tasks: [schedule('sched-live', 'Live schedule', true)] });
      runScheduledAgentTaskNow.mockRejectedValue(new Error('offline'));
      const container = document.createElement('div');
      const root = createRoot(container);
      try {
        await openScheduled(root, container);
        hoverRow(container);
        await act(async () => {
          container.querySelector<HTMLButtonElement>('.agent-schedule-run-btn')?.click();
        });
        expect(container.querySelector('[role="status"]')?.textContent).toBe('offline');
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  });

  it('archives a finished history row from the context menu and moves it to the Archived view, where it can be unarchived', async () => {
    const task = {
      id: 'history-task-1',
      original_prompt: 'Summarize the quarterly report',
      timestamp: '2026-08-12T19:00:00.000Z',
      status: 'completed',
      result_preview: 'Done',
      file_count: 0,
      follow_up_count: 0,
    };
    listAgentTasks.mockImplementation(async (_limit: number, _offset: number, _signal: unknown, options?: { archived?: boolean }) => (
      options?.archived
        ? { agentTasks: [{ ...task, archived_at: '2026-08-13T10:00:00Z' }], total_count: 1, has_more: false }
        : { agentTasks: [task], total_count: 1, has_more: false }
    ));
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <Sidebar
            isExpanded
            canLoadData
            onToggle={() => {}}
            onViewHistoricalAgentTask={() => {}}
            onViewAgentTask={() => {}}
            onViewScheduledAgentTask={() => {}}
            onCreateScheduledAgentTask={() => {}}
          />,
        );
      });
      await vi.waitFor(() => {
        expect(container.querySelector('.sidebar-row')).not.toBeNull();
      });
      expect(listAgentTasks).toHaveBeenLastCalledWith(expect.any(Number), 0, undefined, { archived: false });

      act(() => {
        container.querySelector<HTMLElement>('.sidebar-row')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      });
      await vi.waitFor(() => {
        expect(container.querySelector('.context-menu')).not.toBeNull();
      });
      const archiveItem = Array.from(container.querySelectorAll<HTMLButtonElement>('.context-menu-item'))
        .find(button => button.textContent?.includes('Archive'));
      expect(archiveItem).toBeDefined();

      await act(async () => {
        archiveItem?.click();
      });
      expect(archiveAgentTask).toHaveBeenCalledWith('history-task-1');
      expect(container.querySelector('.sidebar-row')).toBeNull();

      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[aria-label="Archived"]')?.click();
      });
      await vi.waitFor(() => {
        expect(container.querySelector('.sidebar-row')).not.toBeNull();
      });
      expect(listAgentTasks).toHaveBeenLastCalledWith(expect.any(Number), 0, undefined, { archived: true });
      expect(container.querySelector('.sidebar-header-title')?.textContent).toBe('Archived');

      act(() => {
        container.querySelector<HTMLElement>('.sidebar-row')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      });
      await vi.waitFor(() => {
        expect(container.querySelector('.context-menu')).not.toBeNull();
      });
      const unarchiveItem = Array.from(container.querySelectorAll<HTMLButtonElement>('.context-menu-item'))
        .find(button => button.textContent?.includes('Unarchive'));
      expect(unarchiveItem).toBeDefined();
      await act(async () => {
        unarchiveItem?.click();
      });
      expect(unarchiveAgentTask).toHaveBeenCalledWith('history-task-1');
      expect(container.querySelector('.sidebar-row')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('does not offer Archive for a running history row', async () => {
    listAgentTasks.mockResolvedValue({
      agentTasks: [{
        id: 'running-task',
        original_prompt: 'Run the provider fixture',
        timestamp: '2026-08-12T19:00:00.000Z',
        status: 'processing',
        result_preview: '',
        file_count: 0,
        follow_up_count: 0,
      }],
      total_count: 1,
      has_more: false,
    });
    const container = document.createElement('div');
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <Sidebar
            isExpanded
            canLoadData
            onToggle={() => {}}
            onViewHistoricalAgentTask={() => {}}
            onViewAgentTask={() => {}}
            onViewScheduledAgentTask={() => {}}
            onCreateScheduledAgentTask={() => {}}
          />,
        );
      });
      await vi.waitFor(() => {
        expect(container.querySelector('.sidebar-row')).not.toBeNull();
      });
      act(() => {
        container.querySelector<HTMLElement>('.sidebar-row')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      });
      await vi.waitFor(() => {
        expect(container.querySelector('.context-menu')).not.toBeNull();
      });
      const labels = Array.from(container.querySelectorAll('.context-menu-item')).map(el => el.textContent);
      expect(labels.some(label => label?.includes('Archive'))).toBe(false);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
