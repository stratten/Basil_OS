// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../shared/bubble/AnimatedBubble', () => ({ default: () => <canvas /> }));

import Header, { type TaskRemovalControls } from './Header';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

function removal(overrides: Partial<TaskRemovalControls> = {}): TaskRemovalControls {
  return { taskId: 'task-1', onArchive: vi.fn(), onDelete: vi.fn(), busy: false, error: null, onDismissError: vi.fn(), ...overrides };
}

function mount(props: Partial<Parameters<typeof Header>[0]> = {}) {
  act(() => root.render(
    <Header isProcessing={false} isCapturing={false} bubbleMode="ambient" baseColor="#33559B" accentColor="#FFFFFF" expandedTaskTitle="Vendor invoice" {...props} />,
  ));
}

const button = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
const click = (element: Element | null) => act(() => (element as HTMLElement).click());

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('Header archive and delete', () => {
  it('shows Archive and Delete in the hover slot of a task that is not running, using the Pause and Stop shapes', () => {
    mount({ removal: removal() });
    expect(button('Archive task')?.className).toContain('basil-pause-action');
    expect(button('Delete task')?.className).toContain('basil-stop-action--icon');
    expect(container.querySelector('.header-right')?.className).toContain('has-removal-actions');
    expect(container.querySelector('.header-run-actions')).not.toBeNull();
  });

  it('archives at once and asks before deleting, in place of the title', () => {
    const controls = removal();
    mount({ removal: controls });
    click(button('Archive task'));
    expect(controls.onArchive).toHaveBeenCalledTimes(1);

    click(button('Delete task'));
    expect(controls.onDelete).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alertdialog"]')?.textContent).toContain('Delete this task and its follow-ups?');
    expect(container.querySelector('.header-task-title')).toBeNull();

    click(container.querySelector('.inline-delete-confirm__btn:not(.inline-delete-confirm__btn--danger)'));
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(container.querySelector('.header-task-title')?.textContent).toBe('Vendor invoice');

    click(button('Delete task'));
    click(container.querySelector('.inline-delete-confirm__btn--danger'));
    expect(controls.onDelete).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('drops a half-answered delete question when another task opens', () => {
    mount({ removal: removal({ taskId: 'task-1' }) });
    click(button('Delete task'));
    expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
    mount({ removal: removal({ taskId: 'task-2' }) });
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('shows why an archive or delete failed and lets the person dismiss it', () => {
    const controls = removal({ error: 'Stop the task before archiving it.' });
    mount({ removal: controls });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Stop the task before archiving it.');
    click(button('Dismiss message'));
    expect(controls.onDismissError).toHaveBeenCalledTimes(1);
  });

  it('disables both buttons while one is in flight', () => {
    mount({ removal: removal({ busy: true }) });
    expect(button('Archive task')?.disabled).toBe(true);
    expect(button('Delete task')?.disabled).toBe(true);
  });

  it('keeps Pause and Stop, and offers no Archive or Delete, while the task runs', () => {
    mount({ removal: removal(), showCancelStop: true, onCancelRunning: vi.fn() });
    expect(button('Stop')).not.toBeNull();
    expect(button('Archive task')).toBeNull();
    expect(button('Delete task')).toBeNull();
  });

  it('offers nothing when no removal is passed', () => {
    mount();
    expect(button('Archive task')).toBeNull();
    expect(container.querySelector('.header-right')?.className).not.toContain('has-removal-actions');
  });

  it('keeps the two actions beside the title in the embedded toolbar, with the same delete question', () => {
    const controls = removal();
    mount({ embedded: true, taskTitle: 'Vendor invoice', removal: controls });
    expect(container.querySelector('.embedded-task-toolbar-title')?.textContent).toBe('Vendor invoice');
    expect(container.querySelector('.header-run-actions--embedded')).not.toBeNull();
    click(button('Archive task'));
    expect(controls.onArchive).toHaveBeenCalledTimes(1);
    click(button('Delete task'));
    expect(container.querySelector('.embedded-task-toolbar [role="alertdialog"]')).not.toBeNull();
    expect(container.querySelector('.embedded-task-toolbar-title')).toBeNull();
    expect(button('Archive task')).toBeNull();
  });
});
