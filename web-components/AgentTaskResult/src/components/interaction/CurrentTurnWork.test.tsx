// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ThinkingSegment, TimelineEntry } from '../../types';
import CurrentTurnWork from './CurrentTurnWork';
import { splitSettledWork } from './earlierWork';
import { userInteractionsFromTimeline } from './userInteractions';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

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

const segments: ThinkingSegment[] = [
  { iteration: 1, text: 'Plan the export', isComplete: true, recordedAt: '2026-11-29T12:00:30+00:00' },
  { iteration: 2, text: 'Pick the folder', isComplete: true, recordedAt: '2026-11-29T12:02:30+00:00' },
  { iteration: 3, text: 'Write the report', isComplete: false, recordedAt: '2026-11-29T12:05:30+00:00' },
];

const settledTimeline = [
  entry('a', { prompt: 'python export_contacts.py', response: 'Approved' }, 1),
  entry('b', { prompt: 'Which folder should I use?', kind: 'clarification', status: 'answered', response: 'The shared one' }, 3),
];
const waitingTimeline = [...settledTimeline, entry('c', { prompt: 'rm old_exports.txt', status: 'waiting' }, 6)];

function render(props: Partial<Parameters<typeof CurrentTurnWork>[0]> & { timeline?: TimelineEntry[] } = {}) {
  const { timeline = settledTimeline, ...rest } = props;
  act(() => {
    root.render(
      <CurrentTurnWork
        segments={segments}
        interactions={userInteractionsFromTimeline(timeline)}
        isLive
        isRunActive
        collapseForResponse={false}
        runComplete={false}
        folded={false}
        {...rest}
      />,
    );
  });
}

const rowText = () => container.querySelector('.earlier-work-row')?.getAttribute('aria-label') ?? '';
const click = (element: Element | null) => act(() => { element?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('splitSettledWork', () => {
  const interactions = userInteractionsFromTimeline(waitingTimeline);

  it('folds every reasoning pass and every dealt-with exchange, keeping only a waiting request on the page', () => {
    const { folded, visible } = splitSettledWork(segments, interactions);
    expect(folded.segments.map(segment => segment.iteration)).toEqual([1, 2, 3]);
    expect(folded.interactions.map(interaction => interaction.status)).toEqual(['approved', 'answered']);
    expect(visible.segments).toHaveLength(0);
    expect(visible.interactions.map(interaction => interaction.status)).toEqual(['waiting']);
  });

  it('has no arbitrary minimum: a single settled item folds', () => {
    const { folded, visible } = splitSettledWork(segments.slice(0, 1), interactions.slice(0, 1));
    expect(folded.segments).toHaveLength(1);
    expect(folded.interactions).toHaveLength(1);
    expect(visible.interactions).toHaveLength(0);
  });

  it('handles an empty turn', () => {
    const { folded, visible } = splitSettledWork([], []);
    expect(folded.segments).toHaveLength(0);
    expect(visible.interactions).toHaveLength(0);
  });
});

describe('CurrentTurnWork', () => {
  it('shows every pass and exchange on the page while the turn is still running, with no row', () => {
    render();
    expect(container.querySelector('.earlier-work-row')).toBeNull();
    expect(container.textContent).toContain('Write the report');
    expect(container.textContent).toContain('python export_contacts.py');
    expect(container.textContent).toContain('Which folder should I use?');
  });

  it('keeps a request that is waiting for the reader visible while the turn runs', () => {
    render({ timeline: waitingTimeline });
    expect(container.querySelector('.earlier-work-row')).toBeNull();
    expect(container.textContent).toContain('rm old_exports.txt');
  });

  it('folds the whole turn into a closed row once the result is present', () => {
    render({ folded: true });
    expect(rowText()).toContain('3 reasoning passes');
    expect(container.querySelector('.earlier-work-row__toggle')?.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('Write the report');
    expect(container.textContent).not.toContain('python export_contacts.py');
  });

  it('folds a single settled item as well, with no minimum', () => {
    render({ folded: true, segments: segments.slice(0, 1), timeline: [] });
    expect(rowText()).toContain('1 reasoning pass');
  });

  it('keeps a waiting request outside the folded row', () => {
    render({ folded: true, timeline: waitingTimeline });
    expect(container.querySelector('.earlier-work-row')?.textContent).not.toContain('rm old_exports.txt');
    expect(container.textContent).toContain('rm old_exports.txt');
    click(container.querySelector('.earlier-work-row__toggle'));
    expect(container.querySelector('.earlier-work-row')?.textContent).toContain('python export_contacts.py');
  });

  it('opens the row when a jump targets a decision inside it', () => {
    render({ folded: true, timeline: waitingTimeline, reveal: { nonce: 1, entryId: 'user_interaction_a' } });
    expect(container.querySelector('.earlier-work-row__toggle')?.getAttribute('aria-expanded')).toBe('true');
  });

  it('leaves the row closed for a jump to a request that is still waiting', () => {
    render({ folded: true, timeline: waitingTimeline, reveal: { nonce: 2, entryId: 'user_interaction_c' } });
    expect(container.querySelector('.earlier-work-row__toggle')?.getAttribute('aria-expanded')).toBe('false');
  });
});
