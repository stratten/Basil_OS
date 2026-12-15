// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ThinkingSegment, TimelineEntry } from '../../types';
import { InteractionExchanges, ReasoningWithInteractions } from './InteractionExchange';
import MonitoringRow, { latestCheckSummary } from './MonitoringRow';
import {
  groupRoutineChecks,
  isRoutineCheck,
  splitReasoningAroundInteractions,
  userInteractionsFromTimeline,
  type UserInteraction,
} from './userInteractions';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function entry(id: string, fields: Record<string, unknown>, minute: number): TimelineEntry {
  const timestamp = `2026-11-29T12:${String(minute).padStart(2, '0')}:00+00:00`;
  return {
    id: `user_interaction_${id}`,
    type: 'step',
    timestamp,
    content: String(fields.prompt ?? ''),
    detail_kind: 'user_interaction',
    metadata: { user_interaction: { interaction_id: id, asked_at: timestamp, kind: 'approval', status: 'approved', ...fields } },
  };
}

const poll = (id: string, minute: number, extra: Record<string, unknown> = {}) => entry(id, {
  prompt: `tail -n 5 /tmp/suite-${id}.log`,
  automatic: true,
  read_only: true,
  response: 'Auto-approve is on for this task',
  purpose: 'Check suite progress (read-only)',
  ...extra,
}, minute);

const action = (id: string, minute: number) => entry(id, {
  prompt: 'python run_full_suite.py',
  automatic: true,
  response: 'Auto-approve is on for this task',
  purpose: 'Launch the full multi-model refusal suite',
}, minute);

const reasoning = (iteration: number, minute: number): ThinkingSegment => ({
  iteration,
  text: `Thinking ${iteration}`,
  isComplete: true,
  recordedAt: `2026-11-29T12:${String(minute).padStart(2, '0')}:30+00:00`,
});

function blocksFor(timeline: TimelineEntry[], segments: ThinkingSegment[] = []) {
  return groupRoutineChecks(splitReasoningAroundInteractions(segments, userInteractionsFromTimeline(timeline)));
}

describe('isRoutineCheck', () => {
  it('requires an approved, automatic, backend-proven read-only approval', () => {
    const [routine] = userInteractionsFromTimeline([poll('a', 1)]);
    expect(isRoutineCheck(routine)).toBe(true);

    const [notReadOnly] = userInteractionsFromTimeline([action('b', 2)]);
    expect(isRoutineCheck(notReadOnly)).toBe(false);

    const [manual] = userInteractionsFromTimeline([entry('c', { prompt: 'ls', read_only: true }, 3)]);
    expect(manual.readOnly).toBeUndefined();
    expect(isRoutineCheck(manual)).toBe(false);
  });
});

describe('groupRoutineChecks', () => {
  it('folds a run of polls, and the reasoning between them, into one monitoring block', () => {
    const blocks = blocksFor(
      [poll('a', 1), poll('b', 3), poll('c', 5)],
      [reasoning(1, 2), reasoning(2, 4)],
    );

    expect(blocks.map(block => block.type)).toEqual(['monitoring']);
    const [monitoring] = blocks;
    if (monitoring.type !== 'monitoring') throw new Error('expected a monitoring block');
    expect(monitoring.checks).toHaveLength(3);
    expect(monitoring.blocks.map(block => block.type)).toEqual(['interaction', 'reasoning', 'interaction', 'reasoning', 'interaction']);
  });

  it('leaves the latest reasoning outside the fold', () => {
    const blocks = blocksFor([poll('a', 1), poll('b', 3)], [reasoning(1, 4)]);

    expect(blocks.map(block => block.type)).toEqual(['monitoring', 'reasoning']);
  });

  it('never folds an automatic command that changes something, and it ends the run', () => {
    const blocks = blocksFor([poll('a', 1), poll('b', 2), action('go', 3), poll('c', 4), poll('d', 5)]);

    expect(blocks.map(block => block.type)).toEqual(['monitoring', 'interaction', 'monitoring']);
  });

  it('ends the run at a question or a manual approval so the reader still sees it', () => {
    const question = entry('q', { kind: 'clarification', status: 'answered', prompt: 'Which model?', response: 'The big one' }, 3);
    const blocks = blocksFor([poll('a', 1), poll('b', 2), question, poll('c', 4), poll('d', 5)]);

    expect(blocks.map(block => block.type)).toEqual(['monitoring', 'interaction', 'monitoring']);
  });

  it('shows a single check as the ordinary card', () => {
    expect(blocksFor([poll('a', 1)]).map(block => block.type)).toEqual(['interaction']);
    expect(blocksFor([poll('a', 1), action('go', 2), poll('b', 3)]).map(block => block.type)).toEqual(['interaction', 'interaction', 'interaction']);
  });

  it('returns nothing for nothing', () => {
    expect(groupRoutineChecks([])).toEqual([]);
  });
});

describe('latestCheckSummary', () => {
  const base = userInteractionsFromTimeline([poll('a', 1)])[0];

  it('prefers the agent explanation and falls back to the first command line', () => {
    expect(latestCheckSummary(base)).toBe('Check suite progress (read-only)');
    expect(latestCheckSummary({ ...base, purpose: undefined, prompt: 'tail -n 5 log\nwc -l log' })).toBe('tail -n 5 log');
  });

  it('shortens a very long explanation', () => {
    const summary = latestCheckSummary({ ...base, purpose: 'x'.repeat(400) });
    expect(summary.length).toBeLessThanOrEqual(140);
    expect(summary.endsWith('…')).toBe(true);
  });
});

describe('MonitoringRow', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const checks: UserInteraction[] = userInteractionsFromTimeline([poll('a', 1), poll('b', 2), poll('c', 3)]);

  it('says how many checks ran and what the latest was for, with the cards hidden until opened', () => {
    act(() => root.render(<MonitoringRow checks={checks}><div data-testid="inner">original cards</div></MonitoringRow>));

    const toggle = container.querySelector('button')!;
    expect(toggle.textContent).toContain('Monitoring');
    expect(toggle.textContent).toContain('3 read-only checks');
    expect(toggle.textContent).toContain('Check suite progress (read-only)');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-testid="inner"]')).toBeNull();

    act(() => toggle.click());

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('[data-testid="inner"]')?.textContent).toBe('original cards');
    expect(container.querySelector('.basil-collapsible-region [data-testid="inner"]')).not.toBeNull();

    act(() => toggle.click());
    expect(container.querySelector('[data-testid="inner"]')).toBeNull();
  });

  it('renders nothing when there are no checks', () => {
    expect(renderToStaticMarkup(<MonitoringRow checks={[]}><span>x</span></MonitoringRow>)).toBe('');
  });

  it('groups labels and summary inside a wrappable meta container separate from the disclosure chevron', () => {
    act(() => root.render(<MonitoringRow checks={checks}><div data-testid="inner">original cards</div></MonitoringRow>));

    const toggle = container.querySelector('button.monitoring-row__toggle')!;
    const meta = toggle.querySelector('.monitoring-row__meta')!;
    expect(meta).not.toBeNull();
    expect(meta.querySelector('.monitoring-row__title')?.textContent).toBe('Monitoring');
    expect(meta.querySelector('.monitoring-row__count')?.textContent).toBe('3 read-only checks');
    expect(meta.querySelector('.monitoring-row__summary')?.textContent).toBe('Check suite progress (read-only)');
    expect(toggle.children).toHaveLength(2);
    expect(toggle.children[0]).toBe(meta);
    expect(toggle.children[1].tagName.toLowerCase()).toBe('svg');
  });
});

describe('ReasoningWithInteractions with routine checks', () => {
  it('shows one Monitoring row instead of a card per poll, and keeps a meaningful automatic action visible', () => {
    const interactions = userInteractionsFromTimeline([poll('a', 1), poll('b', 2), poll('c', 3), action('go', 4)]);

    const markup = renderToStaticMarkup(
      <ReasoningWithInteractions segments={[]} interactions={interactions} isLive={false} collapseForResponse={false} />,
    );

    expect(markup).toContain('Monitoring');
    expect(markup).toContain('3 read-only checks');
    expect(markup).not.toContain('tail -n 5');
    expect(markup).toContain('Launch the full multi-model refusal suite');
    expect(markup.match(/class="monitoring-row"/g)).toHaveLength(1);
  });
});

describe('InteractionExchanges with routine checks', () => {
  it('folds the checks even when no reasoning is shown between them', () => {
    const interactions = userInteractionsFromTimeline([poll('a', 1), poll('b', 2), action('go', 3)]);

    const markup = renderToStaticMarkup(<InteractionExchanges interactions={interactions} />);

    expect(markup).toContain('2 read-only checks');
    expect(markup).not.toContain('tail -n 5');
    expect(markup).toContain('Launch the full multi-model refusal suite');
  });
});
