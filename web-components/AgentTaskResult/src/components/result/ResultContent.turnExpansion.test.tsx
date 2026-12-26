// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayableAgentTask } from '../../types';
import ResultContent from './ResultContent';
import { applyHostChainExpansion } from '../../app/display/chainExpansionPreference';
import { resetPendingFollowUpsForTests } from '../../store/pendingFollowUps';
import { resetTurnExpansionForTests, useTurnExpansion } from '../../store/turnExpansionStore';
import { TurnExpansionControls } from '../run/TurnExpansionControls';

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

/** Stands in for the run rail, which draws the controls from what the result content publishes. */
function RailControls() {
  const expansion = useTurnExpansion();
  return expansion ? <TurnExpansionControls {...expansion} /> : null;
}

function priorTurn(id: string, text: string) {
  return {
    id,
    agentTaskText: text,
    result: `Result of ${text}`,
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
  agentTaskHistory: [priorTurn('root-task', 'First question'), priorTurn('turn-2', 'Second question')],
  progressSteps: [],
  executionTimeline: [],
  stepDetails: [],
  showWorkflowPlan: false,
  isStreaming: false,
  checkpointAvailable: false,
  thinkingSegments: [],
  delegatedProviderReportCards: [],
} as DisplayableAgentTask;

const longChainTask: DisplayableAgentTask = {
  ...chainTask,
  agentTaskHistory: ['p1', 'p2', 'p3', 'p4', 'p5'].map(id => priorTurn(id, `Question ${id}`)),
} as DisplayableAgentTask;

function mountResult(props: Partial<React.ComponentProps<typeof ResultContent>> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const render = (next: Partial<React.ComponentProps<typeof ResultContent>> = {}) => {
    act(() => {
      root.render(<><ResultContent agentTask={chainTask} onRetry={() => {}} onContinue={() => {}} {...props} {...next} /><RailControls /></>);
    });
  };
  render();
  return {
    container,
    render,
    cleanup: () => {
      act(() => { root.unmount(); });
      container.remove();
    },
  };
}

function mountLongResult(props: Partial<React.ComponentProps<typeof ResultContent>> = {}) {
  return mountResult({ agentTask: longChainTask, ...props });
}

function expandedRunIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.history-card--expanded'))
    .map(card => card.dataset.runContent ?? '');
}

function clickCard(container: HTMLElement, runId: string) {
  act(() => { container.querySelector<HTMLElement>(`[data-run-content="${runId}"]`)!.click(); });
}

function controlButton(container: HTMLElement, label: string): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}

describe('ResultContent earlier turn expansion', () => {
  beforeEach(() => {
    resetPendingFollowUpsForTests();
    resetTurnExpansionForTests();
    applyHostChainExpansion('single');
  });

  afterEach(() => {
    applyHostChainExpansion(undefined);
  });

  it('starts with the two most recent earlier turns open and the older ones collapsed', () => {
    const view = mountLongResult();
    try {
      expect(expandedRunIds(view.container)).toEqual(['p4', 'p5']);
    } finally {
      view.cleanup();
    }
  });

  it('opens every earlier turn of a chain with no more than two, so none is collapsed behind the current turn', () => {
    const view = mountResult();
    try {
      expect(expandedRunIds(view.container)).toEqual(['root-task', 'turn-2']);
    } finally {
      view.cleanup();
    }
  });

  it('slides the open pair forward when a follow-up arrives, closing the oldest of the pair', () => {
    const view = mountLongResult();
    try {
      view.render({
        agentTask: {
          ...longChainTask,
          agentTaskHistory: [...longChainTask.agentTaskHistory, priorTurn('p6', 'Sixth question')],
        } as DisplayableAgentTask,
      });
      expect(expandedRunIds(view.container)).toEqual(['p5', 'p6']);
    } finally {
      view.cleanup();
    }
  });

  it('keeps one older turn open at a time in single mode, beside the two recent ones', () => {
    const view = mountLongResult();
    try {
      clickCard(view.container, 'p1');
      clickCard(view.container, 'p2');
      expect(expandedRunIds(view.container)).toEqual(['p2', 'p4', 'p5']);
      expect(controlButton(view.container, 'Expand all earlier turns')).toBeNull();

      act(() => { controlButton(view.container, 'Collapse all earlier turns')!.click(); });
      expect(expandedRunIds(view.container)).toEqual([]);
      expect(controlButton(view.container, 'Collapse all earlier turns')).toBeNull();
    } finally {
      view.cleanup();
    }
  });

  it('lets the reader close a recent turn and open it again', () => {
    const view = mountLongResult();
    try {
      clickCard(view.container, 'p5');
      expect(expandedRunIds(view.container)).toEqual(['p4']);
      clickCard(view.container, 'p5');
      expect(expandedRunIds(view.container)).toEqual(['p4', 'p5']);
    } finally {
      view.cleanup();
    }
  });

  it('keeps several older turns open in multiple mode and toggles each independently', () => {
    applyHostChainExpansion('multiple');
    const view = mountLongResult();
    try {
      clickCard(view.container, 'p1');
      clickCard(view.container, 'p2');
      expect(expandedRunIds(view.container).sort()).toEqual(['p1', 'p2', 'p4', 'p5']);
      expect(controlButton(view.container, 'Expand all earlier turns')!.disabled).toBe(false);

      clickCard(view.container, 'p1');
      expect(expandedRunIds(view.container).sort()).toEqual(['p2', 'p4', 'p5']);
    } finally {
      view.cleanup();
    }
  });

  it('expands and collapses every earlier turn from the toolbar in multiple mode', () => {
    applyHostChainExpansion('multiple');
    const view = mountLongResult();
    try {
      expect(controlButton(view.container, 'Collapse all earlier turns')!.disabled).toBe(false);

      act(() => { controlButton(view.container, 'Expand all earlier turns')!.click(); });
      expect(expandedRunIds(view.container).sort()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
      expect(controlButton(view.container, 'Expand all earlier turns')!.disabled).toBe(true);

      act(() => { controlButton(view.container, 'Collapse all earlier turns')!.click(); });
      expect(expandedRunIds(view.container)).toEqual([]);
      expect(controlButton(view.container, 'Collapse all earlier turns')!.disabled).toBe(true);
    } finally {
      view.cleanup();
    }
  });

  it('trims to the most recently opened older turn when the setting changes from multiple to single', () => {
    applyHostChainExpansion('multiple');
    const view = mountLongResult();
    try {
      clickCard(view.container, 'p1');
      clickCard(view.container, 'p2');
      act(() => { applyHostChainExpansion('single'); });
      expect(expandedRunIds(view.container)).toEqual(['p2', 'p4', 'p5']);
    } finally {
      view.cleanup();
    }
  });

  it('opens a navigated earlier turn without closing the others in multiple mode', () => {
    applyHostChainExpansion('multiple');
    const view = mountLongResult();
    try {
      clickCard(view.container, 'p1');
      view.render({ navigationRequest: { nonce: 1, runId: 'p2', target: { kind: 'run' } } });
      expect(expandedRunIds(view.container).sort()).toEqual(['p1', 'p2', 'p4', 'p5']);
    } finally {
      view.cleanup();
    }
  });

  it('replaces the older open turn with a navigated older turn in single mode, and leaves the recent ones', () => {
    const view = mountLongResult();
    try {
      clickCard(view.container, 'p1');
      view.render({ navigationRequest: { nonce: 1, runId: 'p2', target: { kind: 'run' } } });
      expect(expandedRunIds(view.container)).toEqual(['p2', 'p4', 'p5']);
    } finally {
      view.cleanup();
    }
  });

  it('does not close any turn when navigating to the current run', () => {
    const view = mountLongResult();
    try {
      clickCard(view.container, 'p1');
      view.render({ navigationRequest: { nonce: 1, runId: 'turn-3', target: { kind: 'run' } } });
      expect(expandedRunIds(view.container)).toEqual(['p1', 'p4', 'p5']);
    } finally {
      view.cleanup();
    }
  });

  it('keeps an open turn the reader can see when a new turn arrives, and closes it once it is above the viewport', () => {
    const view = mountLongResult();
    const main = view.container.querySelector<HTMLElement>('.main-content')!;
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === main) return rect(0, 600);
      if (this.classList.contains('turn-block')) {
        // The reader has scrolled up so that turn p4 fills the top of the window and everything before it is above.
        const order = ['p1', 'p2', 'p3', 'p4', 'p5'].indexOf(this.querySelector<HTMLElement>('[data-run-anchor]')?.dataset.runAnchor ?? '');
        return rect((order - 3) * 300, (order - 3) * 300 + 280);
      }
      return rect(0, 0);
    });
    try {
      expect(expandedRunIds(view.container)).toEqual(['p4', 'p5']);
      view.render({ agentTask: { ...longChainTask, agentTaskHistory: [...longChainTask.agentTaskHistory, priorTurn('p6', 'Sixth question')] } as DisplayableAgentTask });
      expect(expandedRunIds(view.container)).toEqual(['p4', 'p5', 'p6']);
    } finally {
      spy.mockRestore();
      view.cleanup();
    }
  });

  it('withdraws the controls from the rail when the result content leaves', () => {
    applyHostChainExpansion('multiple');
    const view = mountResult();
    try {
      expect(controlButton(view.container, 'Expand all earlier turns')).not.toBeNull();
      act(() => { view.render({ agentTask: { ...chainTask, agentTaskHistory: [] } as DisplayableAgentTask }); });
      expect(controlButton(view.container, 'Expand all earlier turns')).toBeNull();
    } finally {
      view.cleanup();
    }
    resetTurnExpansionForTests();
  });

  it('draws the controls as two light buttons side by side, expand before collapse', () => {
    applyHostChainExpansion('multiple');
    const view = mountResult();
    try {
      const group = view.container.querySelector('.turn-expansion-controls')!;
      expect(Array.from(group.querySelectorAll('button')).map(node => node.getAttribute('aria-label'))).toEqual(['Expand all earlier turns', 'Collapse all earlier turns']);
      expect(Array.from(group.querySelectorAll('svg')).every(node => node.getAttribute('stroke-width') === '1.25')).toBe(true);
    } finally {
      view.cleanup();
    }
  });

  it('renders no toolbar for a single-turn task', () => {
    applyHostChainExpansion('multiple');
    const view = mountResult({ agentTask: { ...chainTask, agentTaskHistory: [] } as DisplayableAgentTask });
    try {
      expect(view.container.querySelector('.turn-expansion-controls')).toBeNull();
    } finally {
      view.cleanup();
    }
  });
});

describe('ResultContent opening a finished task', () => {
  const originalScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');

  beforeEach(() => {
    resetPendingFollowUpsForTests();
    resetTurnExpansionForTests();
    applyHostChainExpansion('single');
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 1840 });
  });

  afterEach(() => {
    if (originalScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', originalScrollHeight);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight;
    applyHostChainExpansion(undefined);
  });

  it('opens a finished multi-turn task at the very bottom, not at the top of its latest request', () => {
    const view = mountResult();
    try {
      expect(view.container.querySelector<HTMLElement>('.main-content')!.scrollTop).toBe(1840);
    } finally {
      view.cleanup();
    }
  });

  it('opens a finished single-turn task at the very bottom too', () => {
    const view = mountResult({ agentTask: { ...chainTask, agentTaskHistory: [] } as DisplayableAgentTask });
    try {
      expect(view.container.querySelector<HTMLElement>('.main-content')!.scrollTop).toBe(1840);
    } finally {
      view.cleanup();
    }
  });

  it('does not jump to the end on open while the task is still running, because live output follows the bottom itself', () => {
    // The live-follow effect also scrolls a running task, so give it nothing to scroll to and check the open effect adds nothing.
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 0 });
    const view = mountResult({ agentTask: { ...chainTask, status: 'processing' } as DisplayableAgentTask });
    try {
      expect(view.container.querySelector<HTMLElement>('.main-content')!.scrollTop).toBe(0);
    } finally {
      view.cleanup();
    }
  });

  it('does not scroll when the caller is about to jump to a specific turn', () => {
    const view = mountResult({ suppressOpenAtLatest: true });
    try {
      expect(view.container.querySelector<HTMLElement>('.main-content')!.scrollTop).toBe(0);
    } finally {
      view.cleanup();
    }
  });

  it('scrolls only once per task, not again when the task object updates', () => {
    const view = mountResult();
    try {
      const main = view.container.querySelector<HTMLElement>('.main-content')!;
      main.scrollTop = 40;
      view.render({ agentTask: { ...chainTask, result: 'Third answer, revised.' } as DisplayableAgentTask });
      expect(main.scrollTop).toBe(40);
    } finally {
      view.cleanup();
    }
  });
});
