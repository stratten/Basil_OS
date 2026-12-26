// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayableAgentTask } from '../../types';
import ResultContent from './ResultContent';
import { applyHostChainExpansion } from '../../app/display/chainExpansionPreference';
import { resetPendingFollowUpsForTests } from '../../store/pendingFollowUps';
import { resetTurnExpansionForTests } from '../../store/turnExpansionStore';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('../../services/bridge', () => ({
  openExternalUrl: vi.fn(),
  openFile: vi.fn(),
}));

vi.mock('../../services/api', () => ({
  saveAgentTaskAsSkill: vi.fn(),
  submitAgentTaskFeedback: vi.fn(),
  isApiReady: vi.fn().mockReturnValue(false),
  getPendingFollowUps: vi.fn().mockResolvedValue({ follow_ups: [] }),
  getReasoningModels: vi.fn().mockResolvedValue({ models: [], current_model: '', api_models_enabled: false }),
}));

function priorTurn(id: string, text: string, result: string) {
  return {
    id,
    agentTaskText: text,
    result,
    status: 'completed',
    files: [],
    reference_paths: [],
    timestamp: '2026-09-24T12:00:00.000Z',
  };
}

const chainTask: DisplayableAgentTask = {
  agentTaskId: 'task-1',
  rootTaskId: 'root-task',
  originalPrompt: 'Third question',
  status: 'completed',
  result: 'Third answer.',
  structuredFiles: [],
  referencePaths: [],
  currentTurnTaskId: 'turn-3',
  agentTaskHistory: [
    priorTurn('root-task', 'First question', 'First answer about Madrid.'),
    priorTurn('turn-2', 'Second question', 'Second answer about Lisbon harbor.'),
    priorTurn('turn-a', 'Fourth question', 'Fourth answer.'),
    priorTurn('turn-b', 'Fifth question', 'Fifth answer.'),
  ],
  progressSteps: [],
  executionTimeline: [],
  stepDetails: [],
  showWorkflowPlan: false,
  isStreaming: false,
  checkpointAvailable: false,
  thinkingSegments: [],
  delegatedProviderReportCards: [],
} as DisplayableAgentTask;

function mountResult() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(<ResultContent agentTask={chainTask} onRetry={() => {}} onContinue={() => {}} />); });
  return {
    container,
    cleanup: () => {
      act(() => { root.unmount(); });
      container.remove();
    },
  };
}

function pressCommandF() {
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })); });
}

function typeQuery(container: HTMLElement, value: string) {
  const input = container.querySelector<HTMLInputElement>('.basil-find-bar input')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setValue.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function expandedRunIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.history-card--expanded')).map(card => card.dataset.runContent ?? '');
}

/** Lets the find rescan (150 ms after the content changes) run, so text that renders a moment after its card opens is counted. */
async function settleRescan() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
}

describe('ResultContent find', () => {
  beforeEach(() => {
    resetPendingFollowUpsForTests();
    resetTurnExpansionForTests();
    applyHostChainExpansion('single');
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    applyHostChainExpansion(undefined);
  });

  it('opens the find bar on Command-F with the focus in it, and closes it on Escape', () => {
    const view = mountResult();
    expect(view.container.querySelector('.basil-find-bar')).toBeNull();
    pressCommandF();
    const input = view.container.querySelector<HTMLInputElement>('.basil-find-bar input');
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    act(() => { input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(view.container.querySelector('.basil-find-bar')).toBeNull();
    view.cleanup();
  });

  it('opens a folded earlier turn that contains the query, counts its text, and folds it again on close', async () => {
    const view = mountResult();
    expect(expandedRunIds(view.container)).toEqual(['turn-a', 'turn-b']);
    pressCommandF();
    typeQuery(view.container, 'lisbon');
    expect(expandedRunIds(view.container)).toEqual(['turn-2', 'turn-a', 'turn-b']);
    await settleRescan();
    expect(view.container.querySelector('.basil-find-bar__count')?.textContent).toMatch(/^1 of [1-9]\d*$/);
    act(() => { view.container.querySelector<HTMLButtonElement>('button[aria-label="Close search"]')!.click(); });
    expect(expandedRunIds(view.container)).toEqual(['turn-a', 'turn-b']);
    view.cleanup();
  });

  it('reports no results and opens nothing for a query no turn contains', () => {
    const view = mountResult();
    pressCommandF();
    typeQuery(view.container, 'zzz-not-here');
    expect(view.container.querySelector('.basil-find-bar__count')?.textContent).toBe('No results');
    expect(expandedRunIds(view.container)).toEqual(['turn-a', 'turn-b']);
    view.cleanup();
  });

  it('finds text in the turn that is already showing without opening any other turn', async () => {
    const view = mountResult();
    pressCommandF();
    typeQuery(view.container, 'third answer');
    await settleRescan();
    expect(view.container.querySelector('.basil-find-bar__count')?.textContent).toMatch(/^1 of [1-9]\d*$/);
    expect(expandedRunIds(view.container)).toEqual(['turn-a', 'turn-b']);
    view.cleanup();
  });
});
