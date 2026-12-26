import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityDetailLatestResult } from '../../entityDetailsApi';
import InspectorLatestResult from '../InspectorLatestResult';

function result(overrides: Partial<EntityDetailLatestResult> = {}): EntityDetailLatestResult {
  return {
    text: 'Short answer.',
    truncated: false,
    turn_id: 'task-1',
    turn_number: 1,
    turn_count: 1,
    is_latest_turn: true,
    status: 'completed',
    timestamp: null,
    ...overrides,
  };
}

const LONG_MARKDOWN = `## Findings\n\n- first point\n- second point\n\n**Bold close.** ${'More detail follows here. '.repeat(30)}`;

// jsdom does no layout, so the measured heights are stood in for: the text is `textHeight` tall and its font is 12px, which makes the six-line fold 108px.
let textHeight = 400;

describe('InspectorLatestResult', () => {
  beforeEach(() => {
    textHeight = 400;
    const realGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null) => {
      const style = realGetComputedStyle(element, pseudo);
      Object.defineProperty(style, 'fontSize', { configurable: true, value: '12px' });
      return style;
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => textHeight });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
  });

  it('renders the result as Markdown, not as raw text', () => {
    const { container } = render(<InspectorLatestResult result={result({ text: '## Findings\n\n- first point\n- second point\n\n**Done**' })} />);
    expect(container.querySelector('h2')?.textContent).toBe('Findings');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect(container.querySelector('strong')?.textContent).toBe('Done');
    expect(container.textContent).not.toContain('##');
  });

  it('shows a short result in full with no Show more button', () => {
    textHeight = 40;
    render(<InspectorLatestResult result={result()} />);
    expect(screen.getByText('Short answer.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('folds a long result and unfolds it with Show more and Show less', () => {
    const { container } = render(<InspectorLatestResult result={result({ text: LONG_MARKDOWN })} />);
    const toggle = screen.getByRole('button', { name: 'Show more' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.basil-expandable-max-height__content.is-clamped')).not.toBeNull();
    expect(container.querySelector<HTMLElement>('.basil-expandable-max-height')?.style.getPropertyValue('--basil-expandable-max-height-collapsed')).toBe('9em');
    // The fade class is on the folded text while the fold hides something, and gone once it is open.
    expect(container.querySelector('.constellation-inspector__latest-result-content.has-overflow.is-clamped')).not.toBeNull();
    fireEvent.click(toggle);
    expect(container.querySelector('.basil-expandable-max-height__content.is-clamped')).toBeNull();
    expect(container.querySelector('.constellation-inspector__latest-result-content.is-clamped')).toBeNull();
    expect(container.querySelector('.constellation-inspector__latest-result-scroll')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy();
  });

  it('describes which turn the answer is from when the task has several turns', () => {
    render(<InspectorLatestResult result={result({ turn_number: 2, turn_count: 3, status: 'awaiting_user_input' })} />);
    expect(screen.getByLabelText('Latest result').textContent).toContain('Turn 2 of 3 · Awaiting user input');
  });

  it('leaves the turn out of the description for a single-turn task', () => {
    render(<InspectorLatestResult result={result()} />);
    const text = screen.getByLabelText('Latest result').textContent ?? '';
    expect(text).toContain('Completed');
    expect(text).not.toContain('Turn 1 of 1');
  });

  it('says so when the newest turn has not produced a result yet', () => {
    render(<InspectorLatestResult result={result({ turn_number: 1, turn_count: 2, is_latest_turn: false })} />);
    expect(screen.getByText(/newest turn has not produced a result yet/)).toBeTruthy();
  });

  it('offers the full result in the task window only when the text was cut and the host can open tasks', () => {
    const onOpenTask = vi.fn();
    const { rerender } = render(<InspectorLatestResult result={result({ truncated: true })} onOpenTask={onOpenTask} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open the full result' }));
    expect(onOpenTask).toHaveBeenCalledTimes(1);
    rerender(<InspectorLatestResult result={result({ truncated: false })} onOpenTask={onOpenTask} />);
    expect(screen.queryByRole('button', { name: 'Open the full result' })).toBeNull();
    rerender(<InspectorLatestResult result={result({ truncated: true })} />);
    expect(screen.queryByRole('button', { name: 'Open the full result' })).toBeNull();
  });
});
