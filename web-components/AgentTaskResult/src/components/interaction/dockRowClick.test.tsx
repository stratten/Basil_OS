// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AgentTaskInputSurface from '../AgentTaskInputSurface';
import ApprovalDock from '../approval/ApprovalDock';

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
  vi.restoreAllMocks();
});

const click = (element: Element | null) => act(() => { element?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

describe('the docked approval bar', () => {
  function renderDock(onRestore: () => void, onStopTask: () => void) {
    act(() => root.render(<ApprovalDock count={1} summary="ls -la" onRestore={onRestore} onStopTask={onStopTask} />));
  }

  it('brings the approval back when clicked anywhere on the bar except Stop', () => {
    const onRestore = vi.fn();
    renderDock(onRestore, vi.fn());

    click(container.querySelector('.approval-dock'));
    click(container.querySelector('.approval-dock__summary'));
    click(container.querySelector('.approval-dock__eyebrow'));

    expect(onRestore).toHaveBeenCalledTimes(3);
  });

  it('restores exactly once from the Review now button, and not at all from Stop', () => {
    const onRestore = vi.fn();
    const onStopTask = vi.fn();
    renderDock(onRestore, onStopTask);

    click(container.querySelector('.decision-btn--primary'));
    expect(onRestore).toHaveBeenCalledTimes(1);

    click(container.querySelector('.decision-btn--stop'));
    expect(onStopTask).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledTimes(1);
  });

  it('does not restore when the click ends a text selection', () => {
    const onRestore = vi.fn();
    renderDock(onRestore, vi.fn());
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'ls' } as Selection);

    click(container.querySelector('.approval-dock__summary'));

    expect(onRestore).not.toHaveBeenCalled();
  });
});

describe('the docked question card', () => {
  function renderSurface(isReviewingOutput: boolean, onResumeQuestion: () => void) {
    act(() => root.render(
      <AgentTaskInputSurface eyebrow="Input required" isReviewingOutput={isReviewingOutput} dockSummary="Which file?" onResumeQuestion={onResumeQuestion}>
        <button type="button" className="question-option">Option</button>
      </AgentTaskInputSurface>,
    ));
  }

  it('brings the question back when clicked anywhere on the docked card', () => {
    const onResumeQuestion = vi.fn();
    renderSurface(true, onResumeQuestion);

    click(container.querySelector('.agent-task-input-dialog'));
    click(container.querySelector('.agent-task-input-dock-summary'));

    expect(onResumeQuestion).toHaveBeenCalledTimes(2);
  });

  it('restores exactly once from the Answer now button', () => {
    const onResumeQuestion = vi.fn();
    renderSurface(true, onResumeQuestion);

    click(container.querySelector('.agent-task-input-dock-action'));

    expect(onResumeQuestion).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the full question is showing, so clicks on its own controls are never intercepted', () => {
    const onResumeQuestion = vi.fn();
    renderSurface(false, onResumeQuestion);

    click(container.querySelector('.agent-task-input-dialog'));
    click(container.querySelector('.question-option'));

    expect(onResumeQuestion).not.toHaveBeenCalled();
  });
});
