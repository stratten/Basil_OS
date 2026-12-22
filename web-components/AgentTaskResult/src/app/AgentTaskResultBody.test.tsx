// @vitest-environment jsdom

import { createRef, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DisplayableAgentTask } from '../types';
import { AgentTaskResultBody } from './AgentTaskResultBody';

vi.mock('../components/header/Header', () => ({
  default: ({ expandedTaskTitle, endOfSpeechSecondsRemaining, handingOff, removal }: { expandedTaskTitle?: string; endOfSpeechSecondsRemaining?: number; handingOff?: boolean; removal?: { taskId: string } }) => (
    <header
      className="widget-header"
      data-expanded-task-title={expandedTaskTitle ?? ''}
      data-end-of-speech={String(endOfSpeechSecondsRemaining)}
      data-handing-off={String(handingOff)}
      data-removal-task={removal?.taskId ?? ''}
    >
      Header
    </header>
  ),
}));
vi.mock('../components/sidebar/Sidebar', () => ({
  default: () => <aside className="sidebar">Sidebar</aside>,
}));
vi.mock('../components/scheduled/ScheduledAgentTaskDetail', () => ({
  default: () => <section>Scheduled task</section>,
}));
vi.mock('../components/DetachedTaskPlaceholder', () => ({
  default: () => <section>Detached task</section>,
}));
vi.mock('./AgentTaskDetailSurface', () => ({
  AgentTaskDetailSurface: () => <main className="agent-task-detail-surface">Result</main>,
}));

const displaySource = {
  agentTaskId: 'task-1',
  rootTaskId: 'task-1',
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
    detailTrayOpen: true,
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

describe('AgentTaskResultBody header capture state', () => {
  const capture = (overrides: Partial<NonNullable<ComponentProps<typeof AgentTaskResultBody>['captureState']>>) => ({
    type: 'followUp' as const,
    isCapturing: false,
    wordsDetected: '',
    audioLevel: 0,
    silenceProgress: 0,
    ...overrides,
  });
  const header = (props: Partial<ComponentProps<typeof AgentTaskResultBody>>) =>
    renderToStaticMarkup(<AgentTaskResultBody {...bodyProps(props)} />);

  it('hands the header the end-of-speech countdown only while the recording is running', () => {
    expect(header({ isCapturing: true, captureState: capture({ isCapturing: true, silenceProgress: 1.2 }) })).toContain('data-end-of-speech="1.2"');
    expect(header({ captureState: capture({ isCapturing: false, silenceProgress: 1.2 }) })).toContain('data-end-of-speech="0"');
    expect(header({ captureState: null })).toContain('data-end-of-speech="0"');
  });

  it('marks the hand-off from the submitted message until the displayed task is running or verifying', () => {
    const submitted = capture({ submitted: true });
    expect(header({ captureState: submitted })).toContain('data-handing-off="true"');
    expect(header({ captureState: submitted, isProcessing: true })).toContain('data-handing-off="false"');
    expect(header({ captureState: submitted, isVerifying: true })).toContain('data-handing-off="false"');
  });

  it('does not mark a hand-off for a canceled recording or when nothing was captured', () => {
    expect(header({ captureState: capture({ submitted: false }) })).toContain('data-handing-off="false"');
    expect(header({ captureState: capture({}) })).toContain('data-handing-off="false"');
    expect(header({ captureState: null })).toContain('data-handing-off="false"');
  });
});

describe('AgentTaskResultBody', () => {
  it('keeps the result subtree mounted but inert while the window is collapsed', () => {
    const markup = renderToStaticMarkup(
      <AgentTaskResultBody {...bodyProps({ isChromeCollapsed: true, detailTrayOpen: true })} />,
    );

    const headerStart = markup.indexOf('class="agent-task-header-shell"');
    const bodyStart = markup.indexOf('class="widget-body"');
    expect(headerStart).toBeGreaterThan(-1);
    expect(bodyStart).toBeGreaterThan(headerStart);
    expect(markup).toContain('class="widget-body" hidden="" aria-hidden="true" inert=""');
    expect(markup).toContain('class="agent-task-detail-surface"');
    expect(markup).not.toContain('calc(100% -');
  });

  it('keeps the task title in a detached window header while expanded', () => {
    const markup = renderToStaticMarkup(
      <AgentTaskResultBody
        {...bodyProps({
          isChromeCollapsed: false,
          detachedRootTaskId: 'task-1',
          displaySource: { ...displaySource, taskTitle: 'Review the Lido token' },
        })}
      />,
    );

    expect(markup).toContain('data-expanded-task-title="Review the Lido token"');
  });

  it('keeps the task title in the main window header while expanded, so it stays visible beside the sidebar', () => {
    const markup = renderToStaticMarkup(
      <AgentTaskResultBody
        {...bodyProps({
          isChromeCollapsed: false,
          detachedRootTaskId: null,
          displaySource: { ...displaySource, taskTitle: 'Review the Lido token' },
        })}
      />,
    );

    expect(markup).toContain('data-expanded-task-title="Review the Lido token"');
  });

  it('does not keep naming the focused task over a scheduled-task surface', () => {
    const base = { isChromeCollapsed: false, detachedRootTaskId: null, displaySource: { ...displaySource, taskTitle: 'Review the Lido token' } };
    expect(renderToStaticMarkup(<AgentTaskResultBody {...bodyProps({ ...base, createScheduledMode: true })} />)).toContain('data-expanded-task-title=""');
    expect(renderToStaticMarkup(<AgentTaskResultBody {...bodyProps({ ...base, selectedScheduledAgentTaskId: 'sched-1' })} />)).toContain('data-expanded-task-title=""');
  });

  it('shows no title when there is no focused task', () => {
    const markup = renderToStaticMarkup(
      <AgentTaskResultBody {...bodyProps({ isChromeCollapsed: false, detachedRootTaskId: null, displaySource: null })} />,
    );
    expect(markup).toContain('data-expanded-task-title=""');
  });
});

describe('AgentTaskResultBody archive and delete', () => {
  const header = (props: Partial<ComponentProps<typeof AgentTaskResultBody>>) =>
    renderToStaticMarkup(<AgentTaskResultBody {...bodyProps(props)} />);
  const stopped = { ...displaySource, status: 'completed' } as DisplayableAgentTask;

  it('offers them for a task that has stopped, in a window of its own or beside the sidebar', () => {
    expect(header({})).toContain('data-removal-task="task-1"');
    expect(header({ detachedRootTaskId: 'task-1' })).toContain('data-removal-task="task-1"');
    expect(header({ displaySource: { ...stopped, status: 'failed' } as DisplayableAgentTask })).toContain('data-removal-task="task-1"');
  });

  it('withholds them while the task runs, waits, is being checked, or is opening', () => {
    expect(header({ showCancelStop: true })).toContain('data-removal-task=""');
    expect(header({ displaySource: { ...stopped, status: 'processing' } as DisplayableAgentTask })).toContain('data-removal-task=""');
    expect(header({ displaySource: { ...stopped, status: 'paused' } as DisplayableAgentTask })).toContain('data-removal-task=""');
    expect(header({ displaySource: { ...stopped, status: 'awaitingInput' } as DisplayableAgentTask })).toContain('data-removal-task=""');
    expect(header({ isVerifying: true })).toContain('data-removal-task=""');
    expect(header({ pendingAgentTaskSelection: { agentTaskId: 'task-2' } as never })).toContain('data-removal-task=""');
  });

  it('withholds them when no task is open, when another window shows it, and on the scheduled surface', () => {
    expect(header({ displaySource: null, viewedDetail: null })).toContain('data-removal-task=""');
    expect(header({ displaySourceDetached: true, detachedDisplayRootId: 'task-1' })).toContain('data-removal-task=""');
    expect(header({ createScheduledMode: true })).toContain('data-removal-task=""');
    expect(header({ selectedScheduledAgentTaskId: 'sched-1' })).toContain('data-removal-task=""');
  });
});
