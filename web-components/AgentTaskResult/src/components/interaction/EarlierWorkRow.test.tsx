// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ThinkingSegment, TimelineEntry } from '../../types';
import EarlierWorkRow, { type EarlierWorkReveal } from './EarlierWorkRow';
import { ReasoningWithInteractions } from './InteractionExchange';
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

const timeline = [
  entry('a', { prompt: 'python export_contacts.py', response: 'Approved' }, 1),
  entry('b', { prompt: 'Which folder should I use?', kind: 'clarification', status: 'answered', response: 'The shared one' }, 3),
];
const interactions = userInteractionsFromTimeline(timeline);
const segments: ThinkingSegment[] = [
  { iteration: 1, text: 'Plan the export', isComplete: true, recordedAt: '2026-11-29T12:00:30+00:00' },
  { iteration: 2, text: 'Pick the folder', isComplete: true, recordedAt: '2026-11-29T12:02:30+00:00' },
];

function renderRow(reveal: EarlierWorkReveal | null = null) {
  act(() => {
    root.render(
      <EarlierWorkRow segments={segments} interactions={interactions} reveal={reveal}>
        <ReasoningWithInteractions segments={segments} interactions={interactions} isLive={false} collapseForResponse={false} />
      </EarlierWorkRow>,
    );
  });
}

const toggle = () => container.querySelector<HTMLButtonElement>('.earlier-work-row__toggle');
const click = (element: Element) => act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('EarlierWorkRow', () => {
  it('stands in for the reasoning and the exchanges with one row of counts, and draws none of them while folded', () => {
    renderRow();

    expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
    const counts = Array.from(container.querySelectorAll('.earlier-work-row__count')).map(count => count.textContent);
    expect(counts).toEqual(['2 reasoning passes', '1 command approved', '1 input submitted']);
    expect(container.querySelector('.interaction-exchange')).toBeNull();
    expect(container.querySelector('.thinking-segments')).toBeNull();
    expect(container.textContent).not.toContain('python export_contacts.py');
  });

  it('opens to every card and reasoning pass in the order they happened, and folds again', () => {
    renderRow();
    click(toggle()!);

    expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelectorAll('.interaction-exchange')).toHaveLength(2);
    expect(container.querySelector('.thinking-segments')).not.toBeNull();
    const text = container.textContent ?? '';
    expect(text.indexOf('python export_contacts.py')).toBeGreaterThan(-1);
    expect(text.indexOf('python export_contacts.py')).toBeLessThan(text.indexOf('Which folder should I use?'));

    click(toggle()!);
    expect(container.querySelector('.interaction-exchange')).toBeNull();
  });

  it('opens and folds through the shared collapsible region, so the height eases instead of snapping', () => {
    renderRow();
    expect(container.querySelector('.basil-collapsible-region')).toBeNull();

    click(toggle()!);
    const region = container.querySelector('.basil-collapsible-region');
    expect(region).not.toBeNull();
    expect(region?.classList.contains('basil-collapsible-region--fade')).toBe(true);
    expect(region?.querySelector('.earlier-work-row__body')).not.toBeNull();
    expect(toggle()?.getAttribute('aria-controls')).toBe(region?.id);
  });

  it('draws nothing for a turn with no reasoning and no exchanges', () => {
    act(() => {
      root.render(<EarlierWorkRow segments={[]} interactions={[]}><span>never drawn</span></EarlierWorkRow>);
    });

    expect(container.querySelector('.earlier-work-row')).toBeNull();
    expect(container.textContent).toBe('');
  });

  it('opens when a jump targets a decision inside it, with the card already on the page', () => {
    renderRow({ nonce: 1, entryId: interactions[1].entryId });

    expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector(`[data-interaction-entry-id="${interactions[1].entryId}"]`)).not.toBeNull();
  });

  it('can be folded again after a jump opened it, and a repeat of the same jump does not reopen it', () => {
    renderRow({ nonce: 1, entryId: interactions[0].entryId });
    click(toggle()!);
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false');

    renderRow({ nonce: 1, entryId: interactions[0].entryId });
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false');

    renderRow({ nonce: 2, entryId: interactions[0].entryId });
    expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
  });

  it('stays folded for a jump to a decision that belongs to another turn', () => {
    renderRow({ nonce: 1, entryId: 'not-in-this-turn' });

    expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
  });
});
