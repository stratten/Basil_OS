// @vitest-environment jsdom

import { act, createRef, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayableAgentTask } from '../types';
import { agentStore } from '../store/agentStore';
import { AgentTaskResultBody } from './AgentTaskResultBody';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('../components/header/Header', () => ({
  default: ({ isProcessing }: { isProcessing: boolean }) => (
    <header data-testid="header" data-processing={String(isProcessing)}>Header</header>
  ),
}));
vi.mock('../components/sidebar/Sidebar', () => ({ default: () => <aside>Sidebar</aside> }));
vi.mock('../components/scheduled/ScheduledAgentTaskDetail', () => ({ default: () => <section>Scheduled task</section> }));
vi.mock('../components/DetachedTaskPlaceholder', () => ({ default: () => <section>Detached task</section> }));
vi.mock('./AgentTaskDetailSurface', () => ({ AgentTaskDetailSurface: () => <main>Result</main> }));

const displaySource = {
  agentTaskId: 'focused',
  rootTaskId: 'focused',
  originalPrompt: 'Create report',
  status: 'completed',
  result: 'Created report.',
  delegatedProviderReportCards: [],
  structuredFiles: [],
  referencePaths: [],
  agentTaskHistory: [],
  progressSteps: [],
  executionTimeline: [],
  stepDetails: [],
  showWorkflowPlan: false,
  isStreaming: false,
  checkpointAvailable: false,
  thinkingSegments: [],
} satisfies DisplayableAgentTask;

function bodyProps(overrides: Partial<ComponentProps<typeof AgentTaskResultBody>> = {}): ComponentProps<typeof AgentTaskResultBody> {
  return {
    rootRef: createRef<HTMLDivElement>(),
    embedded: false,
    isChromeCollapsed: true,
    detachedRootTaskId: null,
    displaySourceDetached: false,
    detachedDisplayRootId: null,
    detachedRootsElsewhere: new Set(),
    detailTrayOpen: false,
    detailTrayWidth: 400,
    onDetailTrayWidthChange: () => {},
    onDetailTrayModeChange: () => {},
    displaySource,
    selectedAgent: null,
    selectedDetail: undefined,
    selectedDetailId: null,
    selectedDetailOwnerId: null,
    followLatestDetail: false,
    hasNewerDetail: false,
    sidebarExpanded: false,
    initialized: true,
    initiallyProcessing: false,
    selectedScheduledAgentTaskId: null,
    createScheduledMode: false,
    scheduledListVersion: 0,
    viewedDetail: displaySource,
    pendingAgentTaskSelection: null,
    missedRunToasts: [],
    captureState: null,
    textFollowUpMode: false,
    isProcessing: false,
    isCapturing: false,
    bubbleMode: 'ambient',
    isCollapseIconRotated: false,
    showCancelStop: false,
    onCancelRunningAgent: () => {},
    runPauseState: undefined,
    isPausing: false,
    onPauseRunningAgent: () => {},
    onResumeRunningAgent: () => {},
    onToggleChromeCollapsed: () => {},
    onToggleSidebar: () => {},
    onViewHistoricalAgentTask: () => {},
    onViewScheduledAgentTask: () => {},
    onCreateScheduledAgentTask: () => {},
    onAgentTaskDeleted: () => {},
    onScheduledCreated: () => {},
    onScheduledUpdated: () => {},
    onExitCreateMode: () => {},
    onViewAgentTask: () => {},
    onRetry: () => {},
    onContinue: () => {},
    onSelectDetail: () => {},
    onCancelTextFollowUp: () => {},
    onStartVoiceFollowUp: () => {},
    onOpenDetailTray: () => {},
    onCloseDetailTray: () => {},
    onJumpToLatestDetail: () => {},
    ...overrides,
  };
}

describe('AgentTaskResultBody collapsed header attention', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  function render(overrides: Partial<ComponentProps<typeof AgentTaskResultBody>> = {}) {
    act(() => root.render(<AgentTaskResultBody {...bodyProps(overrides)} />));
  }

  function bubbleIsProcessing(): boolean {
    return container.querySelector('[data-testid="header"]')?.getAttribute('data-processing') === 'true';
  }

  function addOtherTask(status: 'processing' | 'completed' | 'awaitingInput') {
    act(() => {
      agentStore.registerAgent('other', 'request', { select: false });
      agentStore.updateStatus('other', status);
    });
  }

  beforeEach(() => {
    for (const agent of agentStore.getAllAgents()) agentStore.removeAgent(agent.agentTaskId);
    container = document.createElement('div');
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    for (const agent of agentStore.getAllAgents()) agentStore.removeAgent(agent.agentTaskId);
  });

  it('shows the processing bubble when another task is working while the widget is collapsed', () => {
    addOtherTask('processing');
    render();
    expect(bubbleIsProcessing()).toBe(true);
  });

  it('shows the processing bubble when another task is waiting on the user', () => {
    addOtherTask('awaitingInput');
    render();
    expect(bubbleIsProcessing()).toBe(true);
  });

  it('follows the other task as it starts and finishes', () => {
    render();
    expect(bubbleIsProcessing()).toBe(false);

    addOtherTask('processing');
    expect(bubbleIsProcessing()).toBe(true);

    act(() => agentStore.updateStatus('other', 'completed'));
    expect(bubbleIsProcessing()).toBe(false);
  });

  it('shows the processing bubble for another working task while the widget is expanded, as the sidebar does', () => {
    addOtherTask('processing');
    render({ isChromeCollapsed: false });
    expect(bubbleIsProcessing()).toBe(true);
  });

  it('stays ready while the widget is expanded and no task is working', () => {
    addOtherTask('completed');
    render({ isChromeCollapsed: false });
    expect(bubbleIsProcessing()).toBe(false);
  });

  it('follows another task as it starts and finishes while the widget is expanded', () => {
    render({ isChromeCollapsed: false });
    expect(bubbleIsProcessing()).toBe(false);

    addOtherTask('processing');
    expect(bubbleIsProcessing()).toBe(true);

    act(() => agentStore.updateStatus('other', 'completed'));
    expect(bubbleIsProcessing()).toBe(false);
  });

  it('ignores a task another window owns while the widget is expanded', () => {
    addOtherTask('processing');
    render({ isChromeCollapsed: false, detachedRootsElsewhere: new Set(['other']) });
    expect(bubbleIsProcessing()).toBe(false);
  });

  it('ignores a task another window owns and a detached-task window', () => {
    addOtherTask('processing');
    render({ detachedRootsElsewhere: new Set(['other']) });
    expect(bubbleIsProcessing()).toBe(false);

    render({ detachedRootTaskId: 'focused' });
    expect(bubbleIsProcessing()).toBe(false);
  });
});

describe('AgentTaskResultBody header bubble while the focused item is open in another window', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  const detachedProps = {
    isChromeCollapsed: false,
    displaySourceDetached: true,
    detachedDisplayRootId: 'focused',
    detachedRootsElsewhere: new Set(['focused']),
  } satisfies Partial<ComponentProps<typeof AgentTaskResultBody>>;

  function render(overrides: Partial<ComponentProps<typeof AgentTaskResultBody>> = {}) {
    act(() => root.render(<AgentTaskResultBody {...bodyProps({ ...detachedProps, ...overrides })} />));
  }

  function bubbleIsProcessing(): boolean {
    return container.querySelector('[data-testid="header"]')?.getAttribute('data-processing') === 'true';
  }

  function addTask(id: string, status: 'processing' | 'completed' | 'awaitingInput') {
    act(() => {
      agentStore.registerAgent(id, 'request', { select: false });
      agentStore.updateStatus(id, status);
    });
  }

  beforeEach(() => {
    for (const agent of agentStore.getAllAgents()) agentStore.removeAgent(agent.agentTaskId);
    container = document.createElement('div');
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    for (const agent of agentStore.getAllAgents()) agentStore.removeAgent(agent.agentTaskId);
  });

  it('shows the processing bubble when another task is working, as the sidebar does', () => {
    addTask('other', 'processing');
    render();
    expect(bubbleIsProcessing()).toBe(true);
  });

  it('shows the processing bubble when another task is waiting on the user', () => {
    addTask('other', 'awaitingInput');
    render();
    expect(bubbleIsProcessing()).toBe(true);
  });

  it('shows the processing bubble while the detached focused task itself is working', () => {
    render({ isProcessing: true });
    expect(bubbleIsProcessing()).toBe(true);
  });

  it('shows the focused task waiting on the user as processing and never as the amber input state', () => {
    addTask('focused', 'awaitingInput');
    render({ selectedAgent: agentStore.getAgent('focused') ?? null });
    expect(bubbleIsProcessing()).toBe(true);
  });

  it('stays ready when nothing is working or waiting', () => {
    addTask('other', 'completed');
    render();
    expect(bubbleIsProcessing()).toBe(false);
  });

  it('does not count a task that another window owns, apart from the focused one', () => {
    addTask('other', 'processing');
    render({ detachedRootsElsewhere: new Set(['focused', 'other']) });
    expect(bubbleIsProcessing()).toBe(false);
  });

  it('follows another task as it starts and finishes', () => {
    render();
    expect(bubbleIsProcessing()).toBe(false);
    addTask('other', 'processing');
    expect(bubbleIsProcessing()).toBe(true);
    act(() => agentStore.updateStatus('other', 'completed'));
    expect(bubbleIsProcessing()).toBe(false);
  });

  it('shows another working task for an attached focused item while the widget is expanded', () => {
    addTask('other', 'processing');
    render({ displaySourceDetached: false, detachedDisplayRootId: null, detachedRootsElsewhere: new Set() });
    expect(bubbleIsProcessing()).toBe(true);
  });
});
