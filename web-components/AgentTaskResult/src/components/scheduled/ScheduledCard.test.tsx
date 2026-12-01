// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import ScheduledCard from './ScheduledCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

describe('ScheduledCard', () => {
  it('is a region named by its label and holds its content', () => {
    act(() => root.render(<ScheduledCard label="Task"><p>Body</p></ScheduledCard>));

    const region = container.querySelector('section.scheduled-card')!;
    const heading = region.querySelector('h4.scheduled-card__label')!;
    expect(heading.textContent).toBe('Task');
    expect(region.getAttribute('aria-labelledby')).toBe(heading.id);
    expect(region.querySelector('p')?.textContent).toBe('Body');
  });

  it('adds the class it is given', () => {
    act(() => root.render(<ScheduledCard label="Details" className="extra">x</ScheduledCard>));

    expect(container.querySelector('section')!.className).toBe('scheduled-card extra');
  });
});
