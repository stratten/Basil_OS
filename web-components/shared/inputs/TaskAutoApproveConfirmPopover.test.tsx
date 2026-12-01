// @vitest-environment jsdom

import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TaskAutoApproveConfirmPopover, { TASK_AUTO_APPROVE_CONFIRM_LABEL } from './TaskAutoApproveConfirmPopover';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
let anchor: HTMLButtonElement;

const TITLE = 'Approve every command for this task?';
const MESSAGE = 'Basil will run every command this task proposes.\n\nBlocked commands still ask.';

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  anchor = document.createElement('button');
  anchor.textContent = 'Auto-approve';
  document.body.appendChild(anchor);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  anchor.remove();
});

function popover(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="alertdialog"]');
}

function button(name: string): HTMLButtonElement {
  const found = Array.from(popover()!.querySelectorAll<HTMLButtonElement>('button')).find((candidate) => candidate.textContent === name);
  if (!found) throw new Error(`Expected a ${name} button.`);
  return found;
}

function render(onAnswer = vi.fn(), props: { title?: string; message?: string } = {}) {
  const anchorRef = createRef<HTMLElement>();
  (anchorRef as { current: HTMLElement | null }).current = anchor;
  act(() => {
    root.render(<TaskAutoApproveConfirmPopover anchorRef={anchorRef} title={props.title ?? TITLE} message={props.message ?? MESSAGE} onAnswer={onAnswer} />);
  });
  return onAnswer;
}

describe('TaskAutoApproveConfirmPopover', () => {
  it('is an alert dialog in the document body, named by its title and described by its message', () => {
    render();

    const dialog = popover()!;
    expect(container.contains(dialog)).toBe(false);
    expect(document.body.contains(dialog)).toBe(true);
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe(TITLE);
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toContain('Blocked commands still ask.');
  });

  it('shows each blank-line-separated part of the message as its own paragraph', () => {
    render();

    const paragraphs = Array.from(popover()!.querySelectorAll('p')).map((paragraph) => paragraph.textContent);
    expect(paragraphs).toEqual(['Basil will run every command this task proposes.', 'Blocked commands still ask.']);
  });

  it('puts focus on Cancel, so Enter cannot turn the switch on by accident', () => {
    render();

    expect(document.activeElement).toBe(button('Cancel'));
  });

  it('answers yes from the action that names what it does', () => {
    const onAnswer = render();

    act(() => button(TASK_AUTO_APPROVE_CONFIRM_LABEL).click());

    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith(true);
  });

  it('answers no from Cancel', () => {
    const onAnswer = render();

    act(() => button('Cancel').click());

    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith(false);
  });

  it('answers no on Escape, without letting the page behind see the key', () => {
    const onAnswer = render();
    const reachedPage = vi.fn();
    container.addEventListener('keydown', reachedPage);

    act(() => {
      button('Cancel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });

    expect(onAnswer).toHaveBeenCalledWith(false);
    expect(reachedPage).not.toHaveBeenCalled();
  });

  it('answers no when the user presses anywhere outside it', () => {
    const onAnswer = render();

    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });

    expect(onAnswer).toHaveBeenCalledWith(false);
  });

  it('leaves a press on its own switch for the switch to handle', () => {
    const onAnswer = render();

    act(() => {
      anchor.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });

    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('does not treat a press inside it as outside', () => {
    const onAnswer = render();

    act(() => {
      popover()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });

    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('answers only once however it is closed', () => {
    const onAnswer = render();

    act(() => button(TASK_AUTO_APPROVE_CONFIRM_LABEL).click());
    act(() => button('Cancel').click());
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });

    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith(true);
  });

  it('keeps Tab between its two buttons', () => {
    render();
    const tab = () => button('Cancel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));

    act(() => { tab(); });
    expect(document.activeElement).toBe(button(TASK_AUTO_APPROVE_CONFIRM_LABEL));

    act(() => {
      button(TASK_AUTO_APPROVE_CONFIRM_LABEL).dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(button('Cancel'));
  });

  it('does not pass a click on it up to the box it is drawn from', () => {
    const reachedBox = vi.fn();
    const anchorRef = createRef<HTMLElement>();
    (anchorRef as { current: HTMLElement | null }).current = anchor;
    act(() => {
      root.render(
        <div onClick={reachedBox}>
          <TaskAutoApproveConfirmPopover anchorRef={anchorRef} title={TITLE} message={MESSAGE} onAnswer={vi.fn()} />
        </div>,
      );
    });

    act(() => button('Cancel').click());

    expect(reachedBox).not.toHaveBeenCalled();
  });

  it('opens at the switch, fixed to the window and clear of its edges', () => {
    anchor.getBoundingClientRect = () => ({ left: 40, right: 140, top: 100, bottom: 120, width: 100, height: 20, x: 40, y: 100, toJSON: () => ({}) });
    render();

    const style = popover()!.style;
    expect(style.position).toBe('fixed');
    expect(parseFloat(style.left)).toBeGreaterThanOrEqual(4);
    expect(parseFloat(style.top)).toBeGreaterThanOrEqual(4);
  });

  it('removes itself and its listeners when it closes', () => {
    const onAnswer = render();

    act(() => root.render(<div />));
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });

    expect(popover()).toBeNull();
    expect(onAnswer).not.toHaveBeenCalled();
  });
});
