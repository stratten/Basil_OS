// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayableAgentTask, StructuredFile } from '../../types';
import type {
  AgentTaskArtifactHttpResponse,
  AgentTaskPresentationSummary,
} from '../../artifacts/artifactContract';
import ResultContent from './ResultContent';
import { resetPendingFollowUpsForTests } from '../../store/pendingFollowUps';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('../../services/bridge', () => ({
  openExternalUrl: vi.fn(),
  openFile: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
  getReasoningModels: vi.fn().mockResolvedValue({
    models: [
      { id: 'local-qwen-3.5', name: 'Qwen 3.5', display_name: 'Qwen 3.5', provider: 'local', category: 'local', is_api_model: false },
      { id: 'gpt-5-mini', name: 'GPT-5 mini', display_name: 'GPT-5 mini', provider: 'openai', category: 'api', is_api_model: true },
    ],
    current_model: 'local-qwen-3.5',
    api_models_enabled: true,
  }),
  saveAgentTaskAsSkill: vi.fn(),
  submitAgentTaskFeedback: vi.fn(),
  isApiReady: vi.fn().mockReturnValue(false),
  getPendingFollowUps: vi.fn().mockResolvedValue({ follow_ups: [] }),
}));

vi.mock('../../services/api', () => apiMocks);

const completedTask: DisplayableAgentTask = {
  agentTaskId: 'task-1',
  originalPrompt: 'Summarize the report',
  status: 'completed',
  result: 'The report has been summarized.',
  structuredFiles: [],
  referencePaths: [],
  agentTaskHistory: [],
  progressSteps: [],
  executionTimeline: [{
    id: 'step-1',
    type: 'step',
    timestamp: '2026-07-30T12:00:00Z',
    content: 'Read the report',
    metadata: { progress_step: 'Read the report' },
  }],
  stepDetails: [],
  showWorkflowPlan: false,
  isStreaming: false,
  checkpointAvailable: false,
  thinkingSegments: [{ iteration: 1, text: 'I will review the report.', isComplete: true }],
  delegatedProviderReportCards: [],
};

const presentationSummary: AgentTaskPresentationSummary = {
  agentTaskId: 'task-1',
  lifecycle: 'completed',
  workflow: {},
  artifacts: [],
  artifactCount: 0,
  verificationStatus: 'resolved',
  requiresUserAttention: false,
  delegatedProviderReportCards: [],
};

const reportArtifact: AgentTaskArtifactHttpResponse = {
  artifact_id: 'report-artifact',
  display_name: 'report.md',
  local_path: '/tmp/report.md',
  artifact_kind: 'file',
  operation: 'create',
  lifecycle: 'ready',
  preview: { capability: 'unknown' },
  verification: { status: 'unknown' },
};

const reportFile: StructuredFile = {
  name: 'report.md',
  path: '/tmp/report.md',
  operation: 'create',
  artifact: reportArtifact,
};

describe('ResultContent completed activity history', () => {
  it('moves completed activity below the folded reasoning instead of retaining the live dock', () => {
    const markup = renderToStaticMarkup(
      <ResultContent agentTask={completedTask} onRetry={() => {}} onContinue={() => {}} />,
    );

    const foldedIndex = markup.indexOf('earlier-work-row');
    const activityIndex = markup.indexOf('activity-summary');
    const resultIndex = markup.indexOf('Result:');

    expect(foldedIndex).toBeGreaterThanOrEqual(0);
    // The reasoning of a finished turn is folded into the row, closed, exactly like an earlier turn.
    expect(markup).not.toContain('thinking-segments');
    expect(activityIndex).toBeGreaterThan(foldedIndex);
    expect(activityIndex).toBeLessThan(resultIndex);
    expect(markup).not.toContain('execution-activity-dock');
  });

  it('keeps activity in the dock while processing', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{ ...completedTask, status: 'processing', result: '' }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    expect(markup).toContain('execution-activity-dock');
    expect(markup).not.toContain('activity-summary');
  });

  it('keeps the reasoning of a running turn on the page and folds it into the row only once the result is present', () => {
    const running = renderToStaticMarkup(
      <ResultContent
        agentTask={{ ...completedTask, status: 'processing', result: '' }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );
    expect(running).not.toContain('earlier-work-row');
    expect(running).toContain('thinking-segments');

    const finished = renderToStaticMarkup(
      <ResultContent agentTask={completedTask} onRetry={() => {}} onContinue={() => {}} />,
    );
    expect(finished).toContain('earlier-work-row');
    expect(finished).not.toContain('thinking-segments');
  });

  it('shows attached files before a voice turn has any transcribed prompt text', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{
          ...completedTask,
          originalPrompt: '',
          status: 'processing',
          result: '',
          executionTimeline: [],
          thinkingSegments: [],
          referencePaths: ['/tmp/Quarterly Notes.pdf'],
        }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    expect(markup).toContain('Quarterly Notes.pdf');
  });

  it('shows no attachment list for a turn with neither a prompt nor files', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{
          ...completedTask,
          originalPrompt: '',
          status: 'processing',
          result: '',
          executionTimeline: [],
          thinkingSegments: [],
        }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    expect(markup).not.toContain('attachment-list');
  });

  it('does not mount an empty inline activity container when a completed task has no activity', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{ ...completedTask, executionTimeline: [] }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    expect(markup).not.toContain('margin-bottom:var(--padding-m)');
  });

  it('collapses inline completed activity when focus moves to another task', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(<ResultContent agentTask={completedTask} onRetry={() => {}} onContinue={() => {}} />);
      });
      const firstHeader = container.querySelector<HTMLButtonElement>('.activity-summary-header');
      expect(firstHeader?.getAttribute('aria-expanded')).toBe('false');

      act(() => {
        firstHeader?.click();
      });
      expect(firstHeader?.getAttribute('aria-expanded')).toBe('true');

      act(() => {
        root.render(
          <ResultContent
            agentTask={{ ...completedTask, agentTaskId: 'task-2' }}
            onRetry={() => {}}
            onContinue={() => {}}
          />,
        );
      });
      expect(container.querySelector('.activity-summary-header')?.getAttribute('aria-expanded')).toBe('false');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('keeps completed reasoning present, folded into the row, and expandable', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(<ResultContent agentTask={completedTask} onRetry={() => {}} onContinue={() => {}} />);
      });
      const rowToggle = container.querySelector<HTMLElement>('.earlier-work-row__toggle');
      expect(rowToggle?.textContent).toContain('Reasoning and requests');
      expect(rowToggle?.textContent).toContain('1 reasoning pass');
      expect(container.querySelector('.thinking-pill')).toBeNull();

      act(() => {
        rowToggle?.click();
      });
      const reasoningHeader = container.querySelector<HTMLElement>('.thinking-pill .execution-steps-header');
      const reasoningBody = container.querySelector<HTMLElement>('.thinking-pill .thinking-collapse');
      expect(reasoningHeader?.textContent).toContain('Reasoning');
      expect(reasoningBody?.classList.contains('expanded')).toBe(false);

      act(() => {
        reasoningHeader?.click();
      });
      expect(reasoningBody?.classList.contains('expanded')).toBe(true);
      expect(reasoningBody?.textContent).toContain('I will review the report.');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });
});

describe('ResultContent result footer', () => {
  function footerFor(task: DisplayableAgentTask): Document {
    return new DOMParser().parseFromString(
      renderToStaticMarkup(<ResultContent agentTask={task} onRetry={() => {}} onContinue={() => {}} />),
      'text/html',
    );
  }

  function modelLabelFor(task: DisplayableAgentTask): string | null {
    return footerFor(task).querySelector('.result-footer__model')?.textContent ?? null;
  }

  it('places the timestamp then the model name in a row below the output, not in the Result heading', () => {
    const doc = footerFor({ ...completedTask, modelUsed: 'gpt-5-mini' });
    const footer = doc.querySelector('.result-footer');

    expect(footer).not.toBeNull();
    expect(doc.querySelector('.result-header')?.textContent).toBe('Result:');
    expect(doc.querySelector('.result-header .result-footer__model')).toBeNull();
    const children = Array.from(footer?.children ?? []).map(child => child.className);
    expect(children).toEqual(['result-footer__time', 'result-footer__model']);
    expect(footer?.querySelector('time')?.getAttribute('datetime')).toBe('2026-07-30T12:00:00.000Z');
    const container = doc.querySelector('.result-container');
    expect(container?.compareDocumentPosition(footer as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('puts the copy buttons at the right end of the Result heading row, outside the result text', () => {
    const doc = footerFor({ ...completedTask, modelUsed: 'gpt-5-mini' });

    const header = doc.querySelector('.result-header');
    expect(header?.querySelector('button[aria-label="Copy rich text"]')).not.toBeNull();
    expect(header?.querySelector('button[aria-label="Copy markdown"]')).not.toBeNull();
    expect(header?.lastElementChild?.querySelector('button[aria-label="Copy markdown"]')).not.toBeNull();
    expect(doc.querySelector('.result-container button[aria-label="Copy markdown"]')).toBeNull();
    expect(doc.querySelector('.result-container button[aria-label="Copy rich text"]')).toBeNull();
    expect(header?.textContent).toBe('Result:');
  });

  it('joins the time and the model with a dot', () => {
    expect(modelLabelFor({ ...completedTask, modelUsed: 'gpt-5-mini' })).toBe('· gpt-5-mini');
  });

  it('shows only the time for a run that recorded no model and had no override', () => {
    const doc = footerFor(completedTask);
    expect(doc.querySelector('.result-footer__time')).not.toBeNull();
    expect(doc.querySelector('.result-footer__model')).toBeNull();
  });

  it('falls back to the explicit override for a run that predates the recording', () => {
    expect(modelLabelFor({ ...completedTask, originalModelId: 'local-qwen-3.5' })).toBe('· local-qwen-3.5');
  });

  it('prefers the recorded model over the override', () => {
    expect(modelLabelFor({ ...completedTask, modelUsed: 'gpt-5-mini', originalModelId: 'local-qwen-3.5' })).toBe('· gpt-5-mini');
  });

  it('uses the latest timeline entry for the time and the task timestamp when the timeline is empty', () => {
    const later = {
      ...completedTask,
      executionTimeline: [
        ...completedTask.executionTimeline,
        { id: 'step-2', type: 'step' as const, timestamp: '2026-07-30T12:05:00Z', content: 'Wrote the summary' },
      ],
    };
    expect(footerFor(later).querySelector('time')?.getAttribute('datetime')).toBe('2026-07-30T12:05:00.000Z');
    const fallback = footerFor({ ...completedTask, executionTimeline: [], timestamp: '2026-08-01T09:00:00.000Z' });
    expect(fallback.querySelector('time')?.getAttribute('datetime')).toBe('2026-08-01T09:00:00.000Z');
  });

  it('renders no footer when there is no time, no model, and no fallback to report', () => {
    expect(footerFor({ ...completedTask, executionTimeline: [], timestamp: undefined }).querySelector('.result-footer')).toBeNull();
  });

  it('moves the local fallback notice into the footer', () => {
    const doc = footerFor({ ...completedTask, modelUsed: 'local-qwen-3.5', reasoningFallbackModelUsed: 'local-qwen-3.5' });
    expect(doc.querySelector('.result-footer .result-footer__fallback')?.textContent).toBe('Answered with local fallback');
    expect(doc.querySelector('.result-header')?.textContent).toBe('Result:');
  });

  it('hides the footer while the result is provisional or streaming and keeps the Provisional badge by the heading', () => {
    const provisional = footerFor({ ...completedTask, modelUsed: 'gpt-5-mini', verificationStatus: 'pending' });
    expect(provisional.querySelector('.result-footer')).toBeNull();
    expect(provisional.querySelector('.result-header')?.textContent).toContain('Provisional');

    const streaming = footerFor({ ...completedTask, modelUsed: 'gpt-5-mini', isStreaming: true });
    expect(streaming.querySelector('.result-footer')).toBeNull();
  });

  it('labels a non-success footer under Partial Result', () => {
    const doc = footerFor({ ...completedTask, status: 'failed', errorMessage: 'The tool crashed.', modelUsed: 'gpt-5-mini' });
    expect(doc.querySelector('.result-header')?.textContent).toBe('Partial Result:');
    expect(doc.querySelector('.result-footer__model')?.textContent).toBe('· gpt-5-mini');
  });
});

describe('ResultContent artifact integration', () => {
  it('keeps the lightweight file link after the user-facing result', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{
          ...completedTask,
          presentationSummary: { ...presentationSummary, artifactCount: 1 },
          structuredFiles: [reportFile],
        }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    const activityIndex = markup.indexOf('activity-summary');
    const legacyFileIndex = markup.indexOf('Created: report.md');
    const resultIndex = markup.indexOf('Result:');

    expect(activityIndex).toBeGreaterThanOrEqual(0);
    expect(markup).not.toContain('Work summary');
    expect(legacyFileIndex).toBeGreaterThan(resultIndex);
    expect(markup).not.toContain('agent-task-artifact-dock');
  });

  it('hides supplemental presentation for a task without actual artifacts or delegated work', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{ ...completedTask, status: 'processing', result: '', presentationSummary: undefined, executionTimeline: [] }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    expect(markup).not.toContain('Work summary');
    expect(markup).not.toContain('Artifacts');
  });

  it('does not render an empty terminal artifact dock', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{ ...completedTask, presentationSummary }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    expect(markup).not.toContain('Work summary');
    expect(markup).not.toContain('No artifacts were reported for this task.');
  });

  it('shows a failed outcome, its reason and Retry in the run status card', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{
          ...completedTask,
          status: 'failed',
          errorMessage: 'SECRET failure detail',
          presentationSummary: { ...presentationSummary, lifecycle: 'failed' },
        }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    expect(markup).toContain('run-status-card');
    expect(markup).toContain("Couldn&#x27;t complete");
    expect(markup).toContain('SECRET failure detail');
    expect(markup).toContain('Retry');
    expect(markup).toContain('Partial Result:');
    expect(markup).not.toContain('Partial result alert');
    expect(markup).toContain('activity-summary');
  });

  it('shows one verifying state with a provisional result and no recovery actions', () => {
    for (const status of ['completed', 'failed'] as const) {
      const markup = renderToStaticMarkup(
        <ResultContent
          agentTask={{
            ...completedTask,
            status,
            verificationStatus: 'pending',
            errorMessage: status === 'failed' ? 'provisional failure text' : undefined,
          }}
          onRetry={() => {}}
          onContinue={() => {}}
        />,
      );

      expect(markup).toContain('Verifying the outcome');
      expect(markup).toContain('run-status-card--live');
      expect(markup).toContain('Provisional');
      expect(markup).not.toContain('Retry');
      expect(markup).not.toContain('Partial Result:');
      expect(markup).not.toContain('Partial result alert');
      expect(markup).not.toContain('final result will appear in a moment');
      expect(markup).not.toContain('result-verifying');
      expect(markup).toContain('execution-activity-dock');
      expect(markup).not.toContain('activity-summary');
    }
  });

  it('shows a canceled run as neutral with Run again, never as a failure or a pending question', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{
          ...completedTask,
          status: 'failed',
          isCanceled: true,
          errorMessage: 'Task failed',
          executionTimeline: [
            ...completedTask.executionTimeline,
            {
              id: 'user_interaction_ask-1',
              type: 'step',
              timestamp: '2026-10-04T23:40:02+00:00',
              content: 'sed -n 2p notes.txt',
              detail_kind: 'user_interaction',
              metadata: {
                progress_step: 'Basil asked to run',
                user_interaction: {
                  interaction_id: 'ask-1',
                  kind: 'approval',
                  status: 'waiting',
                  prompt: 'sed -n 2p notes.txt',
                  asked_at: '2026-10-04T23:40:02+00:00',
                },
              },
            },
          ],
        }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    expect(markup).toContain('run-status-card--neutral');
    expect(markup).toContain('Canceled');
    expect(markup).toContain('Run again');
    // The request that was never answered is folded into the row with the rest of the turn's work, counted as an event rather than shown as a pending question.
    expect(markup).toContain('1 other event');
    expect(markup).not.toContain('Waiting for your answer');
    expect(markup).not.toContain('Task failed');
    expect(markup).not.toContain("Couldn&#x27;t complete");
    expect(markup).not.toContain('run-status-card--danger');
  });

  it('words an unanswered request of a canceled run as canceled once the folded row is opened', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <ResultContent
            agentTask={{
              ...completedTask,
              status: 'failed',
              isCanceled: true,
              errorMessage: 'Task failed',
              executionTimeline: [
                ...completedTask.executionTimeline,
                {
                  id: 'user_interaction_ask-1',
                  type: 'step',
                  timestamp: '2026-10-04T23:40:02+00:00',
                  content: 'sed -n 2p notes.txt',
                  detail_kind: 'user_interaction',
                  metadata: {
                    progress_step: 'Basil asked to run',
                    user_interaction: {
                      interaction_id: 'ask-1',
                      kind: 'approval',
                      status: 'waiting',
                      prompt: 'sed -n 2p notes.txt',
                      asked_at: '2026-10-04T23:40:02+00:00',
                    },
                  },
                },
              ],
            }}
            onRetry={() => {}}
            onContinue={() => {}}
          />,
        );
      });
      expect(container.textContent).not.toContain('Canceled - the run ended before this was answered');
      act(() => {
        container.querySelector<HTMLElement>('.earlier-work-row__toggle')?.click();
      });
      expect(container.querySelector('.earlier-work-row')?.textContent).toContain('Canceled - the run ended before this was answered');
      expect(container.textContent).not.toContain('Waiting for your answer');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('does not show a status card for a clean completed run', () => {
    const markup = renderToStaticMarkup(
      <ResultContent agentTask={completedTask} onRetry={() => {}} onContinue={() => {}} />,
    );

    expect(markup).not.toContain('run-status-card');
    expect(markup).not.toContain('Retry');
  });

  it('presents a completed-with-warnings outcome as a partial result with recovery actions and the prefix removed from the body', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{
          ...completedTask,
          outcome: 'completed_with_warnings',
          result: 'Completed with warnings: Created report.',
          errorMessage: 'Recovered retry detail',
        }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    expect(markup).not.toContain('Completed with warnings');
    expect(markup).toContain('run-status-card');
    expect(markup).toContain('Partial result');
    expect(markup).toContain('Retry');
    expect(markup).toContain('Created report.');
  });

  it('keeps structured artifacts out of the main result column', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{ ...completedTask, structuredFiles: [reportFile] }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    expect(markup).not.toContain('agent-task-artifact-dock');
  });

  it('renders a compact delegated-work chip after the user-facing result', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{
          ...completedTask,
          presentationSummary,
          delegatedProviderReportCards: [{
            delegatedAgentRunId: 'run-private-1',
            runStatus: 'supervision_due',
            runRevision: 4,
            captureState: 'available',
            evidenceCount: 25,
            latestSummary: 'Provider completed this turn.',
            verificationState: 'not_applicable',
          }],
        }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    const resultIndex = markup.indexOf('Result:');
    const chipIndex = markup.indexOf('Delegated work');
    expect(chipIndex).toBeGreaterThan(resultIndex);
    expect(markup).toContain('delegated-provider-work-chip--working');
    expect(markup).not.toContain('supervision due');
    expect(markup).not.toContain('run-private-1');
  });
});

describe('ResultContent scheduled follow-up notice', () => {
  async function renderWithPending(task: DisplayableAgentTask, pending: Array<{ root_task_id: string; due_at: string }>) {
    resetPendingFollowUpsForTests();
    apiMocks.isApiReady.mockReturnValue(true);
    apiMocks.getPendingFollowUps.mockResolvedValue({ follow_ups: pending });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<ResultContent agentTask={task} onRetry={() => {}} onContinue={() => {}} />);
    });
    return { container, cleanup: () => { act(() => root.unmount()); container.remove(); } };
  }

  afterEach(() => {
    apiMocks.isApiReady.mockReturnValue(false);
    apiMocks.getPendingFollowUps.mockResolvedValue({ follow_ups: [] });
    resetPendingFollowUpsForTests();
  });

  it('shows the waiting notice for a settled task whose chain has a scheduled follow-up', async () => {
    const due = new Date(Date.now() + 3_600_000).toISOString();
    const { container, cleanup } = await renderWithPending(completedTask, [{ root_task_id: 'task-1', due_at: due }]);
    expect(container.querySelector('[data-testid="follow-up-waiting-notice"]')?.textContent).toContain('Waiting to check again');
    cleanup();
  });

  it('matches by the chain root when the displayed turn is a later follow-up', async () => {
    const due = new Date(Date.now() + 3_600_000).toISOString();
    const { container, cleanup } = await renderWithPending(
      { ...completedTask, agentTaskId: 'turn-2', rootTaskId: 'root-9' },
      [{ root_task_id: 'root-9', due_at: due }],
    );
    expect(container.querySelector('[data-testid="follow-up-waiting-notice"]')).not.toBeNull();
    cleanup();
  });

  it('shows no notice when another chain is the one waiting', async () => {
    const due = new Date(Date.now() + 3_600_000).toISOString();
    const { container, cleanup } = await renderWithPending(completedTask, [{ root_task_id: 'other', due_at: due }]);
    expect(container.querySelector('[data-testid="follow-up-waiting-notice"]')).toBeNull();
    cleanup();
  });

  it('shows no notice while the task is actively working', async () => {
    const due = new Date(Date.now() + 3_600_000).toISOString();
    const { container, cleanup } = await renderWithPending(
      { ...completedTask, status: 'processing' },
      [{ root_task_id: 'task-1', due_at: due }],
    );
    expect(container.querySelector('[data-testid="follow-up-waiting-notice"]')).toBeNull();
    cleanup();
  });
});

describe('ResultContent retry model selector', () => {
  const failedTask: DisplayableAgentTask = {
    ...completedTask,
    status: 'failed',
    errorMessage: 'Something went wrong',
    result: '',
  };

  it('defaults the retry model selector to the model originally used for the failed attempt', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ResultContent
          agentTask={{ ...failedTask, originalModelId: 'gpt-5-mini' }}
          onRetry={() => {}}
          onContinue={() => {}}
        />,
      );
    });
    await act(async () => { await Promise.resolve(); });

    // The picker sits in the status bar's own row, so it is there without opening anything.
    expect(container.querySelector('.execution-activity-dock-header-row .rich-text-model-picker-trigger')?.textContent).toContain('GPT-5 mini');

    act(() => { root.unmount(); });
    container.remove();
  });

  it('passes the currently selected retry model into onRetry', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onRetry = vi.fn();

    await act(async () => {
      root.render(
        <ResultContent
          agentTask={{ ...failedTask, originalModelId: 'gpt-5-mini' }}
          onRetry={onRetry}
          onContinue={() => {}}
        />,
      );
    });
    await act(async () => { await Promise.resolve(); });

    const retryButton = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Retry'));
    act(() => { retryButton?.click(); });

    expect(onRetry).toHaveBeenCalledWith('gpt-5-mini');

    act(() => { root.unmount(); });
    container.remove();
  });
});

describe('ResultContent turn chain and run details', () => {
  const chainTask: DisplayableAgentTask = {
    ...completedTask,
    currentTurnTaskId: 'follow-up-1',
    result: 'Here is the comparison.\n\n• Active app at request: Mail\n\n• Tool calls: 3',
    agentTaskHistory: [{
      id: 'root-task',
      agentTaskText: 'Investigate the workflow',
      result: 'Investigation stopped.',
      errorMessage: 'The tool crashed.',
      status: 'failed',
      files: [],
      reference_paths: [],
      timestamp: '2026-09-24T12:00:00.000Z',
    }],
  };

  it('labels every turn and shows a failed glyph for a failed earlier turn', () => {
    const markup = renderToStaticMarkup(
      <ResultContent agentTask={chainTask} onRetry={() => {}} onContinue={() => {}} />,
    );

    expect(markup).toContain('Initial request');
    expect(markup).toContain('Follow-up 1');
    expect(markup.indexOf('Initial request')).toBeLessThan(markup.indexOf('Follow-up 1'));
    expect(markup).toContain('turn-status-glyph--failed');
    expect(markup).toContain('turn-status-glyph--success');
  });

  it('omits turn labels for a single-turn task', () => {
    const markup = renderToStaticMarkup(
      <ResultContent agentTask={completedTask} onRetry={() => {}} onContinue={() => {}} />,
    );

    expect(markup).not.toContain('turn-label');
  });

  it('focuses the clicked run and marks the focused label', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onFocusRun = vi.fn();

    try {
      act(() => {
        root.render(
          <ResultContent
            agentTask={chainTask}
            onRetry={() => {}}
            onContinue={() => {}}
            focusedRunId="root-task"
            onFocusRun={onFocusRun}
          />,
        );
      });
      const labels = Array.from(container.querySelectorAll<HTMLButtonElement>('button.turn-label--interactive'));

      expect(labels).toHaveLength(2);
      expect(labels[0].getAttribute('aria-pressed')).toBe('true');
      expect(labels[1].getAttribute('aria-pressed')).toBe('false');

      act(() => {
        labels[1].click();
      });

      expect(onFocusRun).toHaveBeenCalledWith('follow-up-1');
    } finally {
      act(() => { root.unmount(); });
      container.remove();
    }
  });

  describe('run map navigation', () => {
    function mockTop(element: Element | null, top: number) {
      if (!element) throw new Error('Expected a navigation element.');
      (element as HTMLElement).getBoundingClientRect = () => ({ top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    }

    function prepareScrollContainer(container: HTMLElement, scrollTop: number): HTMLElement {
      const main = container.querySelector<HTMLElement>('.main-content');
      if (!main) throw new Error('Expected the main content scroller.');
      Object.defineProperty(main, 'clientHeight', { configurable: true, value: 400 });
      Object.defineProperty(main, 'scrollHeight', { configurable: true, value: 2000 });
      Object.defineProperty(main, 'scrollTop', { configurable: true, writable: true, value: scrollTop });
      mockTop(main, 0);
      return main;
    }

    function scrollTo(container: HTMLElement, tops: { root: number; followUp: number }, scrollTop = 500) {
      const main = prepareScrollContainer(container, scrollTop);
      mockTop(container.querySelector('[data-run-anchor="root-task"]'), tops.root);
      mockTop(container.querySelector('[data-run-anchor="follow-up-1"]'), tops.followUp);
      act(() => {
        main.dispatchEvent(new Event('scroll'));
      });
    }

    function renderChain(props: Partial<React.ComponentProps<typeof ResultContent>>) {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      const render = (next: Partial<React.ComponentProps<typeof ResultContent>>) => {
        act(() => {
          root.render(<ResultContent agentTask={chainTask} onRetry={() => {}} onContinue={() => {}} {...props} {...next} />);
        });
      };
      render({});
      return {
        container,
        render,
        cleanup: () => {
          act(() => { root.unmount(); });
          container.remove();
        },
      };
    }

    const scrollToSpy = vi.fn();

    beforeEach(() => {
      scrollToSpy.mockClear();
      Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, writable: true, value: scrollToSpy });
    });

    afterEach(() => {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
    });

    it('expands a prior turn and scrolls to its result once per navigation request', () => {
      const onLocationChange = vi.fn();
      const view = renderChain({ onLocationChange, navigationRequest: null });

      try {
        // The newest earlier turn starts open, so close it first to see the navigation open it again.
        expect(view.container.querySelector('[data-run-content="root-task"] [data-run-section="result"]')).not.toBeNull();
        act(() => { view.container.querySelector<HTMLElement>('[data-run-content="root-task"]')!.click(); });
        expect(view.container.querySelector('[data-run-content="root-task"] [data-run-section="result"]')).toBeNull();
        const request = { nonce: 1, runId: 'root-task', target: { kind: 'section' as const, section: 'result' as const } };
        view.render({ navigationRequest: request });

        const resultSection = view.container.querySelector('[data-run-content="root-task"] [data-run-section="result"]');
        expect(resultSection).not.toBeNull();
        expect(scrollToSpy).toHaveBeenCalledTimes(1);
        expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }));
        expect(resultSection?.hasAttribute('data-navigation-flash')).toBe(true);
        expect(onLocationChange).not.toHaveBeenCalled();

        view.render({ navigationRequest: { ...request } });
        expect(scrollToSpy).toHaveBeenCalledTimes(1);

        // Going to the current turn scrolls there and leaves the earlier turn as it is.
        view.render({ navigationRequest: { nonce: 2, runId: 'follow-up-1', target: { kind: 'run' } } });
        expect(view.container.querySelector('[data-run-content="root-task"] [data-run-section="result"]')).not.toBeNull();
        expect(scrollToSpy).toHaveBeenCalledTimes(2);
      } finally {
        view.cleanup();
      }
    });

    it('skips the navigation ring when the request asks for no flash and keeps it by default', () => {
      const view = renderChain({ navigationRequest: null });

      try {
        view.render({ navigationRequest: { nonce: 1, runId: 'root-task', target: { kind: 'section' as const, section: 'result' as const }, flash: false } });
        const quiet = view.container.querySelector('[data-run-content="root-task"] [data-run-section="result"]');
        expect(quiet).not.toBeNull();
        expect(scrollToSpy).toHaveBeenCalledTimes(1);
        expect(quiet?.hasAttribute('data-navigation-flash')).toBe(false);

        view.render({ navigationRequest: { nonce: 2, runId: 'root-task', target: { kind: 'section' as const, section: 'result' as const } } });
        expect(scrollToSpy).toHaveBeenCalledTimes(2);
        expect(view.container.querySelector('[data-run-content="root-task"] [data-run-section="result"]')?.hasAttribute('data-navigation-flash')).toBe(true);
      } finally {
        view.cleanup();
      }
    });

    it('reports the turn whose label crosses the location threshold', () => {
      const onLocationChange = vi.fn();
      const view = renderChain({ onLocationChange });

      try {
        scrollTo(view.container, { root: -50, followUp: 300 });
        expect(onLocationChange).toHaveBeenLastCalledWith('root-task');
        scrollTo(view.container, { root: -400, followUp: 100 });
        expect(onLocationChange).toHaveBeenLastCalledWith('follow-up-1');
        scrollTo(view.container, { root: -400, followUp: 100 });
        expect(onLocationChange).toHaveBeenCalledTimes(2);
        scrollTo(view.container, { root: -50, followUp: 300 });
        expect(onLocationChange).toHaveBeenLastCalledWith('root-task');
        scrollTo(view.container, { root: -50, followUp: 300 }, 1600);
        expect(onLocationChange).toHaveBeenLastCalledWith('follow-up-1');
        expect(onLocationChange).toHaveBeenCalledTimes(4);
        scrollTo(view.container, { root: 0, followUp: 100 }, 0);
        expect(onLocationChange).toHaveBeenLastCalledWith('root-task');
        expect(onLocationChange).toHaveBeenCalledTimes(5);
      } finally {
        view.cleanup();
      }
    });

    it('ignores turns passed over by a map scroll until arrival or user input', () => {
      const onLocationChange = vi.fn();
      const view = renderChain({ onLocationChange });

      try {
        view.render({ navigationRequest: { nonce: 1, runId: 'root-task', target: { kind: 'run' } } });
        expect(scrollToSpy).toHaveBeenCalledTimes(1);

        scrollTo(view.container, { root: -500, followUp: 100 });
        expect(onLocationChange).not.toHaveBeenCalled();
        scrollTo(view.container, { root: 0, followUp: 600 });
        expect(onLocationChange).not.toHaveBeenCalled();
        scrollTo(view.container, { root: -500, followUp: 100 });
        expect(onLocationChange).toHaveBeenLastCalledWith('follow-up-1');

        view.render({ navigationRequest: { nonce: 2, runId: 'root-task', target: { kind: 'run' } } });
        expect(scrollToSpy).toHaveBeenCalledTimes(2);
        scrollTo(view.container, { root: -500, followUp: 100 });
        expect(onLocationChange).toHaveBeenCalledTimes(1);

        const main = view.container.querySelector<HTMLElement>('.main-content');
        act(() => {
          main?.dispatchEvent(new Event('wheel', { bubbles: true }));
        });
        scrollTo(view.container, { root: -500, followUp: 100 });
        expect(onLocationChange).toHaveBeenCalledTimes(2);
        expect(onLocationChange).toHaveBeenLastCalledWith('follow-up-1');
      } finally {
        view.cleanup();
      }
    });
  });

  it('moves the finalizer metadata into a collapsed run details section', () => {
    const markup = renderToStaticMarkup(
      <ResultContent agentTask={chainTask} onRetry={() => {}} onContinue={() => {}} />,
    );

    expect(markup).toContain('Here is the comparison.');
    expect(markup).toContain('run-details-toggle');
    expect(markup).toContain('3 tool calls · Mail');
    expect(markup).not.toContain('run-details-list');
    expect(markup).not.toContain('Active app at request');
  });
});

describe('ResultContent connections', () => {
  it('lists the connections the run was told to use under its request', () => {
    const markup = renderToStaticMarkup(
      <ResultContent
        agentTask={{ ...completedTask, connectionReferences: [{ id: 'conn-gmail', name: 'Gmail' }] }}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );

    expect(markup).toContain('data-attachment-kind="connection"');
    expect(markup).toContain('>Gmail<');
    expect(markup.indexOf('>Gmail<')).toBeLessThan(markup.indexOf('Result:'));
  });

  it('shows no connection chips when the run used none', () => {
    const markup = renderToStaticMarkup(
      <ResultContent agentTask={completedTask} onRetry={() => {}} onContinue={() => {}} />,
    );

    expect(markup).not.toContain('data-attachment-kind="connection"');
  });
  it('places content passed as afterResult inside the scrolling body, after the result', () => {
    const markup = renderToStaticMarkup(
      <ResultContent agentTask={completedTask} onRetry={() => {}} onContinue={() => {}} afterResult={<section data-testid="embedded">Decisions</section>} />,
    );

    expect(markup).toContain('data-testid="embedded"');
    expect(markup.indexOf('Result:')).toBeLessThan(markup.indexOf('data-testid="embedded"'));
    const body = markup.slice(markup.indexOf('class="main-content"'));
    expect(body.indexOf('data-testid="embedded"')).toBeGreaterThan(-1);
  });
});
