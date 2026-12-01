// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayableAgentTask } from '../../types';
import { RunStatusCard, statusFor } from './RunStatusCard';
import {
  activitySignature,
  formatAge,
  formatLastResultNotice,
  formatQuietNotice,
  lastToolResultAtMs,
} from './quietActivity';
import { deriveRunPhase } from './runPhase';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let mockWait: { resumeAtMs: number; reason: string } | undefined;
vi.mock('../../store/agentWaits', () => ({
  useAgentWait: () => mockWait,
}));

vi.mock('../../services/api', () => ({
  getReasoningModels: vi.fn().mockResolvedValue({ models: [], current_model: 'local-qwen-3.5', api_models_enabled: true }),
}));

const workingTask: DisplayableAgentTask = {
  agentTaskId: 'task-quiet',
  originalPrompt: 'Check disk usage',
  status: 'processing',
  result: '',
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
  delegatedProviderReportCards: [],
};

let container: HTMLDivElement;
let root: Root;

function render(task: DisplayableAgentTask) {
  act(() => {
    root.render(
      <RunStatusCard
        agentTask={task}
        phase={deriveRunPhase(task)}
        showTrail={false}
        hasUnreadLiveContent={false}
        onJumpToLatestContent={() => {}}
        onRetry={() => {}}
        onContinue={() => {}}
      />,
    );
  });
}

function statusText(): string {
  return container.querySelector('.run-status-label')?.textContent ?? '';
}

describe('formatQuietNotice', () => {
  it('reads in seconds below a minute', () => {
    expect(formatQuietNotice(45)).toBe('No new activity for 45s');
  });

  it('reads in minutes and zero-padded seconds from a minute up', () => {
    expect(formatQuietNotice(60)).toBe('No new activity for 1m 00s');
    expect(formatQuietNotice(125)).toBe('No new activity for 2m 05s');
  });

  it('never reports a negative duration', () => {
    expect(formatQuietNotice(-3)).toBe('No new activity for 0s');
  });
});

describe('activitySignature', () => {
  it('changes with new steps, more result text, and more reasoning, and not otherwise', () => {
    const base = activitySignature(workingTask);

    expect(activitySignature({ ...workingTask })).toBe(base);
    expect(activitySignature({ ...workingTask, currentStep: 'Reading the file' })).not.toBe(base);
    expect(activitySignature({ ...workingTask, result: 'Partial answer' })).not.toBe(base);
    expect(activitySignature({
      ...workingTask,
      thinkingSegments: [{ iteration: 1, text: 'Considering options', isComplete: false }],
    })).not.toBe(base);
    expect(activitySignature({
      ...workingTask,
      executionTimeline: [{ id: 'e1', type: 'step', content: 'Planning', timestamp: '2026-10-27T15:00:00Z' }],
    })).not.toBe(base);
  });
});

describe('RunStatusCard quiet notice', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('says nothing while a working run is within normal latency', () => {
    render(workingTask);
    act(() => { vi.advanceTimersByTime(29_000); });

    expect(statusText()).toBe('Working');
  });

  it('reports the silence once a working run has produced nothing for 30 seconds', () => {
    render(workingTask);
    act(() => { vi.advanceTimersByTime(45_000); });

    expect(statusText()).toContain('Working · No new activity for 45s');
  });

  it('clears the notice the moment new activity arrives', () => {
    render(workingTask);
    act(() => { vi.advanceTimersByTime(45_000); });
    expect(statusText()).toContain('No new activity');

    render({ ...workingTask, currentStep: 'Reading the output' });

    expect(statusText()).toBe('Working');
  });

  it('keeps counting from the last change rather than from the notice', () => {
    render(workingTask);
    act(() => { vi.advanceTimersByTime(20_000); });
    render({ ...workingTask, result: 'Streaming text' });
    act(() => { vi.advanceTimersByTime(35_000); });

    expect(statusText()).toContain('No new activity for 35s');
  });

  it('adds the silence after the elapsed time while verifying', () => {
    render({ ...workingTask, status: 'completed', verificationStatus: 'pending', result: 'Done.' });
    act(() => { vi.advanceTimersByTime(40_000); });

    expect(statusText()).toContain('Verifying the outcome · 40s · No new activity for 40s');
  });

  it('never reports silence for a settled run', () => {
    render({ ...workingTask, status: 'completed', result: 'Done.' });
    act(() => { vi.advanceTimersByTime(120_000); });

    expect(statusText()).not.toContain('No new activity');
  });
});

describe('formatAge and the last-result notice', () => {
  it('reads in seconds, minutes, and hours', () => {
    expect(formatAge(45)).toBe('45s');
    expect(formatAge(240)).toBe('4m');
    expect(formatAge(3900)).toBe('1h 05m');
    expect(formatAge(-5)).toBe('0s');
  });

  it('is silent while the last result is recent, and names its age afterwards', () => {
    expect(formatLastResultNotice(null)).toBeUndefined();
    expect(formatLastResultNotice(119)).toBeUndefined();
    expect(formatLastResultNotice(120)).toBe('Last result 2m ago');
    expect(formatLastResultNotice(240)).toBe('Last result 4m ago');
  });
});

describe('lastToolResultAtMs', () => {
  it('is the newest tool result, ignoring steps, heartbeats, and unreadable times', () => {
    const timeline = [
      { id: 'a', type: 'tool_complete' as const, content: 'one', timestamp: '2026-11-29T12:00:00Z' },
      { id: 'b', type: 'step' as const, content: 'Waiting for the build', timestamp: '2026-11-29T12:30:00Z' },
      { id: 'c', type: 'step' as const, detail_kind: 'tool_result', content: 'two', timestamp: '2026-11-29T12:10:00Z' },
      { id: 'd', type: 'tool_complete' as const, content: 'bad', timestamp: 'not a time' },
    ];

    expect(lastToolResultAtMs(timeline)).toBe(Date.parse('2026-11-29T12:10:00Z'));
    expect(lastToolResultAtMs([])).toBeNull();
    expect(lastToolResultAtMs(undefined)).toBeNull();
  });
});

describe('statusFor liveness', () => {
  const working = deriveRunPhase(workingTask);

  it('turns the strip into a wait notice with the reason and the next check time', () => {
    const resumeAtMs = new Date(2026, 10, 29, 12, 49, 0).getTime();
    const status = statusFor(workingTask, working, 0, 0, {
      wait: { resumeAtMs, reason: 'the suite to finish (28 of 76 done).' },
      lastResultAgeSeconds: 240,
    });

    expect(status.label).toBe('Waiting');
    expect(status.summary).toBe('Waiting for the suite to finish (28 of 76 done)');
    expect(status.detail).toMatch(/^next check at .*12:49.* · Last result 4m ago$/);
  });

  it('reads plainly when the wait has no reason and the last result is recent', () => {
    const status = statusFor(workingTask, working, 0, 0, { wait: { resumeAtMs: Date.now() + 60_000, reason: '  ' }, lastResultAgeSeconds: 10 });

    expect(status.summary).toBe('Waiting before checking again');
    expect(status.detail).not.toContain('Last result');
  });

  it('adds the age of the last result after the silence notice when no wait is under way', () => {
    expect(statusFor(workingTask, working, 0, 45, { lastResultAgeSeconds: 300 }).detail).toBe('No new activity for 45s · Last result 5m ago');
    expect(statusFor(workingTask, working, 0, 0, { lastResultAgeSeconds: 300 }).detail).toBe('Last result 5m ago');
    expect(statusFor(workingTask, working, 0, 0, {}).detail).toBeUndefined();
  });
});

describe('RunStatusCard liveness', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T12:40:00Z'));
    mockWait = undefined;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    mockWait = undefined;
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('shows the wait in the strip itself, so it is visible however far the thread is scrolled', () => {
    mockWait = { resumeAtMs: Date.parse('2026-11-29T12:50:00Z'), reason: 'the suite to finish' };
    render(workingTask);

    expect(statusText()).toContain('Waiting · next check at');
    expect(container.querySelector('.execution-activity-dock-latest')?.textContent).toBe('Waiting for the suite to finish');
  });

  it('counts the age of the last result and keeps counting through repeated heartbeats of the same status', () => {
    const task = {
      ...workingTask,
      executionTimeline: [{ id: 'r1', type: 'tool_complete' as const, content: 'Fetched', timestamp: '2026-11-29T12:39:00Z' }],
    };
    render(task);
    expect(statusText()).toBe('Working');

    act(() => { vi.advanceTimersByTime(4 * 60_000); });

    expect(statusText()).toContain('Last result 5m ago');
  });

  it('does not report a last result for a settled run', () => {
    render({
      ...workingTask,
      status: 'completed',
      result: 'Done.',
      executionTimeline: [{ id: 'r1', type: 'tool_complete' as const, content: 'Fetched', timestamp: '2026-11-29T12:00:00Z' }],
    });

    expect(statusText()).not.toContain('Last result');
  });
});
