// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTaskHistoryItem, TimelineEntry } from '../../types';

const { getAgentTaskExecutionTimeline } = vi.hoisted(() => ({ getAgentTaskExecutionTimeline: vi.fn() }));
vi.mock('../../services/api', () => ({ getAgentTaskExecutionTimeline }));

import { resetTurnTimelinesForTests } from '../../store/turnTimelineStore';
import { HistoryCard } from './HistoryCard';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
let respond: Array<{ resolve: (entries: TimelineEntry[]) => void; reject: (error: Error) => void }>;

const approval: TimelineEntry = {
  id: 'ask-1',
  type: 'step',
  timestamp: '2026-11-25T12:00:03Z',
  content: 'Approve the command',
  detail_kind: 'user_interaction',
  metadata: {
    user_interaction: { kind: 'approval', status: 'approved', prompt: 'Run the export?', asked_at: '2026-11-25T12:00:03Z', responded_at: '2026-11-25T12:00:04Z', response: 'Approved' },
  },
} as TimelineEntry;

const fullTimeline: TimelineEntry[] = [
  ...Array.from({ length: 4 }, (_, index) => ({
    id: `step-${index}`,
    type: 'step' as const,
    timestamp: `2026-11-25T12:00:0${index}Z`,
    content: `Step ${index + 1} reading a file`,
    metadata: { progress_step: `Step ${index + 1} reading a file` },
  })),
  approval,
];

function item(overrides: Partial<AgentTaskHistoryItem> = {}): AgentTaskHistoryItem {
  return {
    id: 'older-turn',
    agentTaskText: 'Export the contacts',
    result: 'Exported.',
    files: [],
    reference_paths: [],
    timestamp: '2026-11-25T12:00:00.000Z',
    executionTimeline: [approval],
    timelineComplete: false,
    ...overrides,
  };
}

const activityHeader = () => container.querySelector<HTMLButtonElement>('.activity-summary-header');
const click = (element: Element) => act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

function render(history: AgentTaskHistoryItem, isExpanded = true) {
  act(() => {
    root.render(<HistoryCard item={history} isExpanded={isExpanded} onToggle={() => {}} />);
  });
}

beforeEach(() => {
  resetTurnTimelinesForTests();
  respond = [];
  getAgentTaskExecutionTimeline.mockReset().mockImplementation(() => new Promise((resolve, reject) => {
    respond.push({
      resolve: entries => resolve({ agent_task_id: 'older-turn', execution_timeline: entries }),
      reject,
    });
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('HistoryCard with a lean timeline', () => {
  it('folds the decisions it already holds into one row, shows them when opened, and a plain Activity row without a count', () => {
    render(item());
    expect(container.textContent).toContain('1 command approved');
    expect(container.textContent).not.toContain('Run the export?');
    click(container.querySelector('.earlier-work-row__toggle')!);
    expect(container.textContent).toContain('Run the export?');
    expect(activityHeader()?.textContent).toBe('Activity');
    expect(container.textContent).not.toMatch(/\d+ updates?/);
    expect(getAgentTaskExecutionTimeline).not.toHaveBeenCalled();
  });

  it('opens the folded decisions when a jump targets one of them, so the card is on the page to scroll to', () => {
    act(() => {
      root.render(<HistoryCard item={item()} isExpanded onToggle={() => {}} revealInteraction={{ nonce: 1, entryId: 'ask-1' }} />);
    });
    expect(container.textContent).toContain('Run the export?');
    expect(container.querySelector('[data-interaction-entry-id="ask-1"]')).not.toBeNull();
  });

  it('fetches nothing for a collapsed card', () => {
    render(item(), false);
    expect(getAgentTaskExecutionTimeline).not.toHaveBeenCalled();
  });

  it('still offers Activity when the lean timeline is empty', () => {
    render(item({ executionTimeline: [] }));
    expect(activityHeader()?.textContent).toBe('Activity');
  });

  it('fetches that run only when Activity is opened, shows progress, then the whole activity', async () => {
    render(item());
    click(activityHeader()!);
    expect(getAgentTaskExecutionTimeline).toHaveBeenCalledTimes(1);
    expect(getAgentTaskExecutionTimeline).toHaveBeenCalledWith('older-turn');
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Loading activity…');

    respond[0].resolve(fullTimeline);
    await flush();

    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(activityHeader()?.textContent).toMatch(/Activity · \d+ updates?/);
    expect(container.querySelectorAll('.execution-step-row').length).toBeGreaterThan(1);
    expect(getAgentTaskExecutionTimeline).toHaveBeenCalledTimes(1);
  });

  it('does not fetch again when the same run is opened a second time', async () => {
    render(item());
    click(activityHeader()!);
    respond[0].resolve(fullTimeline);
    await flush();
    click(activityHeader()!);
    click(activityHeader()!);
    expect(getAgentTaskExecutionTimeline).toHaveBeenCalledTimes(1);
  });

  it('offers a retry when the fetch fails, and retries on request', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    render(item());
    click(activityHeader()!);
    respond[0].reject(new Error('503'));
    await flush();

    const retry = container.querySelector<HTMLButtonElement>('.activity-fulldetails-toggle');
    expect(retry?.textContent).toContain('Try again');
    click(retry!);
    expect(getAgentTaskExecutionTimeline).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Loading activity…');

    respond[1].resolve(fullTimeline);
    await flush();
    expect(activityHeader()?.textContent).toMatch(/Activity · \d+ updates?/);
    debug.mockRestore();
  });

  it('closing Activity before the fetch finishes leaves it closed when the activity arrives', async () => {
    render(item());
    click(activityHeader()!);
    click(activityHeader()!);
    respond[0].resolve(fullTimeline);
    await flush();
    expect(activityHeader()?.getAttribute('aria-expanded')).toBe('false');
    expect(activityHeader()?.textContent).toMatch(/Activity · \d+ updates?/);
  });
});

describe('HistoryCard with a complete timeline', () => {
  it('shows the count straight away and never fetches', () => {
    render(item({ timelineComplete: undefined, executionTimeline: fullTimeline }));
    expect(activityHeader()?.textContent).toMatch(/Activity · \d+ updates?/);
    expect(getAgentTaskExecutionTimeline).not.toHaveBeenCalled();
  });

  it('renders the same lean card on the server without touching the network', () => {
    const markup = renderToStaticMarkup(<HistoryCard item={item()} isExpanded onToggle={() => {}} />);
    expect(markup).toContain('Activity');
    expect(getAgentTaskExecutionTimeline).not.toHaveBeenCalled();
  });
});
