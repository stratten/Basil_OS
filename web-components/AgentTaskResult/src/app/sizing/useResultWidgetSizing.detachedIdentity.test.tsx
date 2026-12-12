// @vitest-environment jsdom

import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DisplayableAgentTask } from '../../types';
import { useResultWidgetSizing } from './useResultWidgetSizing';
import * as bridge from '../../services/bridge';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('../../services/bridge', () => ({
  requestResize: vi.fn(),
  reportWidgetHeaderHeight: vi.fn(),
}));

const baseDisplaySource = {
  agentTaskId: 'task-1',
  status: 'completed',
  isStreaming: false,
  result: 'done',
  originalPrompt: '',
  delegatedProviderReportCards: [],
  structuredFiles: [],
  referencePaths: [],
  showWorkflowPlan: false,
  agentTaskHistory: [],
  progressSteps: [],
  executionTimeline: [],
  stepDetails: [],
  checkpointAvailable: false,
  thinkingSegments: [],
} satisfies DisplayableAgentTask;

interface ChromeState {
  isChromeCollapsed: boolean;
  handleToggleChromeCollapsed: () => void;
}

function IdentityHarness({
  displaySource,
  detached,
  onState,
}: {
  displaySource: DisplayableAgentTask;
  detached: boolean;
  onState: (state: ChromeState) => void;
}) {
  const { isChromeCollapsed, handleToggleChromeCollapsed } = useResultWidgetSizing({
    displaySource,
    selectedAgent: null,
    viewedDetail: null,
    sidebarExpanded: false,
    embedded: false,
    displaySourceDetached: detached,
  });
  useEffect(() => {
    onState({ isChromeCollapsed, handleToggleChromeCollapsed });
  }, [handleToggleChromeCollapsed, isChromeCollapsed, onState]);
  return null;
}

describe('useResultWidgetSizing when the displayed task changes while collapsed', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const states: ChromeState[] = [];
  const onState = (state: ChromeState) => states.push(state);
  const latest = () => states[states.length - 1];
  const show = (agentTaskId: string, detached: boolean) => {
    act(() => {
      root.render(<IdentityHarness displaySource={{ ...baseDisplaySource, agentTaskId }} detached={detached} onState={onState} />);
    });
  };
  const expandRequests = () => vi.mocked(bridge.requestResize).mock.calls.filter(([, , intent]) => intent === 'expanded');

  function startCollapsedOnTask1() {
    states.length = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    show('task-1', false);
    act(() => latest().handleToggleChromeCollapsed());
    expect(latest().isChromeCollapsed).toBe(true);
    vi.mocked(bridge.requestResize).mockClear();
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    act(() => root.unmount());
    container.remove();
  });

  it('stays collapsed when the display moves to a task that is open in a detached window', () => {
    startCollapsedOnTask1();

    show('task-2', true);

    expect(latest().isChromeCollapsed).toBe(true);
    expect(expandRequests()).toEqual([]);
  });

  it('still resets for a task that is not open in another window', () => {
    startCollapsedOnTask1();

    show('task-2', false);

    expect(latest().isChromeCollapsed).toBe(false);
  });

  it('tells the native window to expand when it un-collapses for a task that is not open in another window, so the compact size limits are lifted', () => {
    startCollapsedOnTask1();

    show('task-2', false);

    const requests = expandRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0][0]).toBe(window.innerWidth);
    expect(requests[0][1]).toBe(window.innerHeight);
  });

  it('sends no expand request when an expanded window changes task', () => {
    startCollapsedOnTask1();
    act(() => latest().handleToggleChromeCollapsed());
    expect(latest().isChromeCollapsed).toBe(false);
    vi.mocked(bridge.requestResize).mockClear();

    show('task-2', false);

    expect(expandRequests()).toEqual([]);
  });

  it('resets on the next change to a task that no other window shows, so the gate is not sticky', () => {
    startCollapsedOnTask1();
    show('task-2', true);
    expect(latest().isChromeCollapsed).toBe(true);

    show('task-3', false);

    expect(latest().isChromeCollapsed).toBe(false);
  });

  it('does nothing different for an expanded window', () => {
    startCollapsedOnTask1();
    act(() => latest().handleToggleChromeCollapsed());
    expect(latest().isChromeCollapsed).toBe(false);

    show('task-2', true);

    expect(latest().isChromeCollapsed).toBe(false);
  });
});
