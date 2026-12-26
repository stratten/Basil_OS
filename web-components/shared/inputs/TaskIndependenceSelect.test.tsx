// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TaskIndependenceSelect, { TASK_INDEPENDENCE_TOOLTIP } from './TaskIndependenceSelect';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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

function render(props: Partial<React.ComponentProps<typeof TaskIndependenceSelect>> = {}) {
  const onChange = vi.fn();
  act(() => {
    root.render(<TaskIndependenceSelect level="independent" defaultLevel="independent" onChange={onChange} {...props} />);
  });
  return onChange;
}

function trigger(): HTMLButtonElement {
  const element = container.querySelector<HTMLButtonElement>('.tokenized-select__trigger');
  if (!element) throw new Error('Expected the trigger.');
  return element;
}

describe('TaskIndependenceSelect', () => {
  it('shows the level and marks the Settings default', () => {
    render({ level: 'careful', defaultLevel: 'independent' });

    expect(trigger().textContent).toContain('Careful');
    expect(trigger().textContent).not.toContain('(default)');
    expect(trigger().getAttribute('title')).toBe(TASK_INDEPENDENCE_TOOLTIP);

    render({ level: 'independent', defaultLevel: 'independent' });
    expect(trigger().textContent).toContain('Independent (default)');
  });

  it('lists the three levels in the open list and reports the one chosen', () => {
    const onChange = render({ level: 'independent', defaultLevel: 'independent' });

    act(() => trigger().click());
    const options = Array.from(document.querySelectorAll<HTMLButtonElement>('.tokenized-select__option'));
    expect(options.map((option) => option.textContent)).toEqual(['Careful', 'Balanced', 'Independent (default)']);

    act(() => options[0].click());
    expect(onChange).toHaveBeenCalledWith('careful');
  });

  it('cannot be opened while disabled and shows the error as its tooltip', () => {
    render({ disabled: true, error: 'The independence setting could not be changed.' });

    expect(trigger().disabled).toBe(true);
    expect(trigger().getAttribute('title')).toBe('The independence setting could not be changed.');
    expect(container.querySelector('.task-independence-select.has-error')).not.toBeNull();
  });
});
