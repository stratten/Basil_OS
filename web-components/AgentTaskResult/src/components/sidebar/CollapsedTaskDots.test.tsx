// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTaskRowProps } from './AgentTaskRow';
import CollapsedTaskDots from './CollapsedTaskDots';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();

function row(overrides: Partial<AgentTaskRowProps> = {}): AgentTaskRowProps {
  return {
    id: 'task-1',
    title: 'Email and Slack catch-up',
    status: 'completed',
    timestamp: hoursAgo(2),
    fileCount: 0,
    followUpCount: 0,
    hasUnreadResult: false,
    isSelected: false,
    onSelect: () => {},
    ...overrides,
  };
}

function render(items: AgentTaskRowProps[]) {
  act(() => {
    root.render(<CollapsedTaskDots items={items} />);
  });
}

const dots = () => Array.from(container.querySelectorAll<HTMLButtonElement>('.collapsed-task-dot'));

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('CollapsedTaskDots', () => {
  it('draws one dot for each task with recent activity, named by its title and state, and none for old quiet ones', () => {
    render([
      row({ id: 'running', title: 'Image setup', status: 'processing', currentStep: 'Working', timestamp: hoursAgo(70) }),
      row({ id: 'done', title: 'Email catch-up', status: 'completed' }),
      row({ id: 'failed', title: 'Salesforce renewal', status: 'failed' }),
      row({ id: 'old', title: 'Old chat', timestamp: hoursAgo(72) }),
    ]);

    expect(dots().map(dot => dot.getAttribute('aria-label'))).toEqual([
      'Image setup. Running',
      'Email catch-up. Finished',
      'Salesforce renewal. Failed',
    ]);
    expect(dots().every(dot => dot.title === dot.getAttribute('aria-label'))).toBe(true);
  });

  it('draws nothing at all when no task has recent activity', () => {
    render([row({ timestamp: hoursAgo(100) })]);

    expect(container.querySelector('.collapsed-task-dots')).toBeNull();
  });

  it('puts a blue dot beside a task with unseen activity, and not beside the one on screen', () => {
    render([
      row({ id: 'unseen', title: 'Unseen', hasUnreadResult: true }),
      row({ id: 'seen', title: 'Seen' }),
      row({ id: 'selected', title: 'Selected', hasUnreadResult: true, isSelected: true }),
    ]);

    const [unseen, seen, selected] = dots();
    expect(unseen.querySelector('.collapsed-task-dot__unread')).not.toBeNull();
    expect(unseen.getAttribute('aria-label')).toBe('Unseen. Finished, new activity');
    expect(seen.querySelector('.collapsed-task-dot__unread')).toBeNull();
    expect(selected.querySelector('.collapsed-task-dot__unread')).toBeNull();
  });

  it('marks the open task as pressed and names what a waiting task needs', () => {
    render([
      row({ id: 'open', title: 'Open', isSelected: true }),
      row({ id: 'waiting', title: 'Waiting', status: 'processing', needsApproval: true, attentionPreview: 'Approval needed' }),
    ]);

    const [open, waiting] = dots();
    expect(open.getAttribute('aria-pressed')).toBe('true');
    expect(open.classList.contains('is-selected')).toBe(true);
    expect(waiting.getAttribute('aria-pressed')).toBe('false');
    expect(waiting.getAttribute('aria-label')).toBe('Waiting. Approval needed');
    expect(waiting.querySelector('.agent-task-processing-spinner--attention')).not.toBeNull();
  });

  it("opens the task it stands for, as pressing the task's row does", () => {
    const onSelect = vi.fn();
    render([row({ id: 'a', title: 'A', onSelect }), row({ id: 'b', title: 'B', onSelect })]);

    act(() => {
      dots()[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it("opens the task in its own window on a double-click, as double-clicking its row does", () => {
    const onDetach = vi.fn();
    render([row({ id: 'a', title: 'A', onDetach }), row({ id: 'b', title: 'B', onDetach })]);

    act(() => {
      dots()[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });

    expect(onDetach).toHaveBeenCalledTimes(1);
    expect(onDetach).toHaveBeenCalledWith('b');
  });

  it("hands a right-click to the row's menu handler with the event and the task id", () => {
    const onContextMenu = vi.fn();
    render([row({ id: 'a', title: 'A', onContextMenu }), row({ id: 'b', title: 'B', onContextMenu })]);

    act(() => {
      dots()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 12, clientY: 34 }));
    });

    expect(onContextMenu).toHaveBeenCalledTimes(1);
    expect(onContextMenu.mock.calls[0][1]).toBe('a');
    expect((onContextMenu.mock.calls[0][0] as MouseEvent).clientX).toBe(12);
    expect((onContextMenu.mock.calls[0][0] as MouseEvent).clientY).toBe(34);
  });

  it('ignores a double-click or right-click on a dot whose row offers neither', () => {
    render([row({ id: 'a', title: 'A' })]);

    expect(() => act(() => {
      dots()[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      dots()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    })).not.toThrow();
  });

  it('shows a waiting mark for a finished task that will check again, and the running mark for a running one', () => {
    const later = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    render([
      row({ id: 'waiting', title: 'Waiting', nextFollowUpAt: later }),
      row({ id: 'running', title: 'Running', status: 'processing' }),
    ]);

    const [waiting, running] = dots();
    expect(waiting.getAttribute('aria-label')).toBe('Waiting. Waiting to check again');
    expect(running.querySelector('.agent-task-processing-spinner')).not.toBeNull();
  });
});
