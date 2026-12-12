// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TaskAutoApproveToggle from './TaskAutoApproveToggle';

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

function toggle(): HTMLButtonElement {
  const element = container.querySelector<HTMLButtonElement>('button[role="switch"]');
  if (!element) throw new Error('Expected the switch.');
  return element;
}

function render(props: Partial<React.ComponentProps<typeof TaskAutoApproveToggle>> = {}) {
  const onChange = vi.fn();
  act(() => {
    root.render(<TaskAutoApproveToggle enabled={false} onChange={onChange} {...props} />);
  });
  return onChange;
}

describe('TaskAutoApproveToggle', () => {
  it('is a labeled switch that reports off', () => {
    render();

    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(toggle().textContent).toBe('Auto-approve');
    expect(toggle().classList.contains('is-on')).toBe(false);
  });

  it('reports on and is marked as a standing risk', () => {
    render({ enabled: true });

    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(toggle().classList.contains('is-on')).toBe(true);
  });

  it('asks for the opposite state when clicked', () => {
    const turnedOn = render();
    act(() => toggle().click());
    expect(turnedOn).toHaveBeenCalledWith(true);

    const turnedOff = render({ enabled: true });
    act(() => toggle().click());
    expect(turnedOff).toHaveBeenCalledWith(false);
  });

  it('explains what it does, including what still asks, while off', () => {
    render();

    expect(toggle().title).toContain('without asking you first');
    expect(toggle().title).toContain('still ask');
  });

  it('says how to turn it off while on', () => {
    render({ enabled: true });

    expect(toggle().title).toContain('turn this off');
  });

  it('cannot be clicked again while a change is waiting on the user, and says it is busy', () => {
    const onChange = render({ pending: true });

    expect(toggle().disabled).toBe(true);
    expect(toggle().getAttribute('aria-busy')).toBe('true');
    expect(toggle().classList.contains('is-pending')).toBe(true);
    act(() => toggle().click());
    expect(onChange).not.toHaveBeenCalled();
  });

  it('cannot be clicked while disabled', () => {
    const onChange = render({ disabled: true });

    expect(toggle().disabled).toBe(true);
    act(() => toggle().click());
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows why a change failed as its tooltip and marks the failure', () => {
    render({ error: 'Basil is not running.' });

    expect(toggle().title).toBe('Basil is not running.');
    expect(toggle().classList.contains('has-error')).toBe(true);
  });

  describe('confirmation', () => {
    const QUESTION = { title: 'Approve every command for this task?', message: 'Basil will run every command.' };

    function dialog(): HTMLElement | null {
      return document.body.querySelector<HTMLElement>('[role="alertdialog"]');
    }

    it('shows no question unless one is waiting', () => {
      render({ pending: true });

      expect(dialog()).toBeNull();
    });

    it('draws the waiting question in a popover and marks the switch as confirming', () => {
      render({ pending: true, confirmation: QUESTION });

      expect(dialog()?.textContent).toContain(QUESTION.title);
      expect(toggle().classList.contains('is-confirming')).toBe(true);
      expect(toggle().getAttribute('aria-haspopup')).toBe('dialog');
    });

    it('stays clickable while the question is open, and the click cancels it instead of asking again', () => {
      const onChange = vi.fn();
      const onConfirmationAnswer = vi.fn();
      act(() => {
        root.render(<TaskAutoApproveToggle enabled={false} pending confirmation={QUESTION} onChange={onChange} onConfirmationAnswer={onConfirmationAnswer} />);
      });

      expect(toggle().disabled).toBe(false);
      act(() => toggle().click());

      expect(onConfirmationAnswer).toHaveBeenCalledTimes(1);
      expect(onConfirmationAnswer).toHaveBeenCalledWith(false);
      expect(onChange).not.toHaveBeenCalled();
    });

    function popoverButton(name: string): HTMLButtonElement {
      return Array.from(dialog()!.querySelectorAll<HTMLButtonElement>('button')).find((candidate) => candidate.textContent === name)!;
    }

    function renderConfirming(onConfirmationAnswer: (allow: boolean) => void) {
      act(() => {
        root.render(<TaskAutoApproveToggle enabled={false} pending confirmation={QUESTION} onChange={vi.fn()} onConfirmationAnswer={onConfirmationAnswer} />);
      });
    }

    it('reports the popover\'s yes', () => {
      const onConfirmationAnswer = vi.fn();
      renderConfirming(onConfirmationAnswer);

      act(() => popoverButton('Turn on auto-approve').click());

      expect(onConfirmationAnswer).toHaveBeenCalledWith(true);
    });

    it('hands focus back to the switch once the answer has been taken and the switch is usable again', () => {
      renderConfirming(vi.fn());
      act(() => popoverButton('Cancel').click());
      render({ pending: true, confirmation: null });
      (document.activeElement as HTMLElement | null)?.blur();

      render({ pending: false, confirmation: null });

      expect(document.activeElement).toBe(toggle());
    });

    it('does not take focus from something the user moved to in the meantime', () => {
      const elsewhere = document.createElement('input');
      document.body.appendChild(elsewhere);
      renderConfirming(vi.fn());
      act(() => popoverButton('Cancel').click());
      render({ pending: true, confirmation: null });
      elsewhere.focus();

      render({ pending: false, confirmation: null });

      expect(document.activeElement).toBe(elsewhere);
      elsewhere.remove();
    });

    it('reports the popover\'s no', () => {
      const onConfirmationAnswer = vi.fn();
      renderConfirming(onConfirmationAnswer);

      act(() => popoverButton('Cancel').click());

      expect(onConfirmationAnswer).toHaveBeenCalledWith(false);
    });

    it('closes the popover once the question is gone, and waits on the backend with the switch disabled', () => {
      render({ pending: true, confirmation: QUESTION });

      render({ pending: true, confirmation: null });

      expect(dialog()).toBeNull();
      expect(toggle().disabled).toBe(true);
    });

    it('does not cover the popover with the switch\'s own tooltip', () => {
      render({ pending: true, confirmation: QUESTION });

      expect(toggle().hasAttribute('title')).toBe(false);
    });

    it('draws no question while its box is inert, so a box on its way out or folded cannot make a second popover', () => {
      container.setAttribute('inert', '');

      render({ pending: true, confirmation: QUESTION });

      expect(dialog()).toBeNull();
      expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(0);
    });

    it('draws the question once its box stops being inert, and withdraws it when the box is made inert', async () => {
      container.setAttribute('inert', '');
      render({ pending: true, confirmation: QUESTION });
      expect(dialog()).toBeNull();

      await act(async () => {
        container.removeAttribute('inert');
        await Promise.resolve();
      });
      expect(dialog()).not.toBeNull();

      await act(async () => {
        container.setAttribute('inert', '');
        await Promise.resolve();
      });
      expect(dialog()).toBeNull();
    });

    it('draws one popover when two switches for the same task are mounted and only one is reachable', () => {
      const hidden = document.createElement('div');
      hidden.setAttribute('inert', '');
      document.body.appendChild(hidden);
      const hiddenRoot = createRoot(hidden);
      act(() => {
        hiddenRoot.render(<TaskAutoApproveToggle enabled={false} pending confirmation={QUESTION} onChange={vi.fn()} onConfirmationAnswer={vi.fn()} />);
      });

      render({ pending: true, confirmation: QUESTION });

      expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(1);
      act(() => hiddenRoot.unmount());
      hidden.remove();
    });
  });
});
