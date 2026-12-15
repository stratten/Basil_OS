// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayableAgentTask } from '../../types';
import type { ConnectionState } from '../../store/connectionStates';
import { deriveRunPhase } from './runPhase';
import { RunStatusCard, statusFor } from './RunStatusCard';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const sendConnectionAction = vi.fn();
let mockConnectionState: ConnectionState | undefined;

vi.mock('../../services/api', () => ({
  isApiReady: () => false,
  getReasoningModels: vi.fn().mockResolvedValue({ models: [], current_model: undefined }),
  sendConnectionAction: (...args: unknown[]) => sendConnectionAction(...args),
}));

vi.mock('../../services/bridge', () => ({
  reportProblem: vi.fn(),
  showDiagnosticLogs: vi.fn(),
}));

vi.mock('../../store/agentWaits', () => ({
  useAgentWait: () => undefined,
}));

vi.mock('../../store/connectionStates', () => ({
  useConnectionState: () => mockConnectionState,
}));

function baseTask(overrides: Partial<DisplayableAgentTask> = {}): DisplayableAgentTask {
  return {
    agentTaskId: 'task-conn-1',
    originalPrompt: 'Set up image generation',
    status: 'processing',
    result: '',
    structuredFiles: [],
    referencePaths: [],
    agentTaskHistory: [],
    progressSteps: [],
    executionTimeline: [],
    stepDetails: [],
    showWorkflowPlan: false,
    isStreaming: true,
    checkpointAvailable: false,
    thinkingSegments: [],
    delegatedProviderReportCards: [],
    ...overrides,
  };
}

describe('RunStatusCard connection status and escape hatches', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mockConnectionState = undefined;
    sendConnectionAction.mockReset();
    sendConnectionAction.mockResolvedValue({ success: true, status: 'ok' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderCard(task: DisplayableAgentTask) {
    act(() => {
      root.render(
        <RunStatusCard
          agentTask={task}
          phase={deriveRunPhase(task)}
          showTrail
          hasUnreadLiveContent={false}
          onJumpToLatestContent={() => {}}
          onRetry={() => {}}
          onContinue={() => {}}
        />,
      );
    });
  }

  function clickButton(label: string) {
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'));
    const match = buttons.find(btn => btn.textContent?.trim() === label);
    expect(match).toBeDefined();
    act(() => {
      match!.click();
    });
  }

  it("shows fallback countdown and Retry now / Switch now / Don't switch during call-1 reconnect", async () => {
    const now = 1_750_000_010_000;
    const connection: ConnectionState = {
      state: 'reconnecting',
      modelLabel: 'Claude Sonnet 5.5',
      startedAtMs: now - 10_000,
      attempt: 2,
      nextRetryAtMs: now + 6_000,
      deadlineAtMs: now + 20_000,
      fallbackModelLabel: 'Qwen 3 30B',
      reason: 'Connection error.',
    };
    const task = baseTask();
    const phase = deriveRunPhase(task);

    const status = statusFor(task, phase, 0, 40, { connection, nowMs: now });
    expect(status.tone).toBe('attention');
    expect(status.label).toBe('Connection lost');
    expect(status.detail).toContain('Retrying in 6s');
    expect(status.detail).toContain('switching to Qwen 3 30B in 20s');

    mockConnectionState = connection;
    renderCard(task);

    await act(async () => {
      clickButton('Retry now');
      await Promise.resolve();
    });
    expect(sendConnectionAction).toHaveBeenCalledWith('task-conn-1', 'retry_now');

    await act(async () => {
      clickButton('Switch now');
      await Promise.resolve();
    });
    expect(sendConnectionAction).toHaveBeenCalledWith('task-conn-1', 'switch_fallback_now');

    await act(async () => {
      clickButton("Don't switch");
      await Promise.resolve();
    });
    expect(sendConnectionAction).toHaveBeenCalledWith('task-conn-1', 'dont_switch_pause');
  });

  it('shows mid-run reconnect countdown and Retry now / Pause now', async () => {
    const now = 1_750_000_010_000;
    const connection: ConnectionState = {
      state: 'reconnecting',
      modelLabel: 'Claude Sonnet 5.5',
      startedAtMs: now - 10_000,
      attempt: 3,
      nextRetryAtMs: now + 8_000,
      deadlineAtMs: now + 130_000,
      fallbackModelLabel: null,
      reason: 'ReadTimeout',
    };
    const task = baseTask();
    const phase = deriveRunPhase(task);

    const status = statusFor(task, phase, 0, 45, { connection, nowMs: now });
    expect(status.label).toBe('Connection lost');
    expect(status.detail).toBe('Retrying in 8s · pauses in 2m 10s');

    mockConnectionState = connection;
    renderCard(task);

    await act(async () => {
      clickButton('Pause now');
      await Promise.resolve();
    });
    expect(sendConnectionAction).toHaveBeenCalledWith('task-conn-1', 'pause_now');
  });

  it('shows Waiting on <Model> when a cloud stream is silent past 30s', () => {
    const now = 1_750_000_045_000;
    const connection: ConnectionState = {
      state: 'waiting_for_model',
      modelLabel: 'Claude Sonnet 5.5',
      startedAtMs: now - 42_000,
      attempt: 0,
      nextRetryAtMs: null,
      deadlineAtMs: null,
      fallbackModelLabel: null,
      reason: '',
    };
    const task = baseTask();
    const phase = deriveRunPhase(task);

    const status = statusFor(task, phase, 0, 42, { connection, nowMs: now });
    expect(status.tone).toBe('attention');
    expect(status.label).toBe('Waiting on Claude Sonnet 5.5');
    expect(status.detail).toBe('No response for 42s');
  });

  it('labels a connection-loss pause clearly instead of generic Paused', () => {
    const task = baseTask({ status: 'paused', isStreaming: false });
    const phase = deriveRunPhase(task);
    const status = statusFor(task, phase, 0, 0, { connectionLost: true });
    expect(status.tone).toBe('attention');
    expect(status.label).toBe('Connection lost');
    expect(status.summary).toContain('resume or switch models');
  });
});
