// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  openDetachedAgentTask: vi.fn(),
  closeDetachedAgentTask: vi.fn(),
}));
vi.mock('../services/bridge', () => bridge);

import DetachedTaskPlaceholder, { BRING_TO_FRONT_TOOLTIP, RETURN_TO_THIS_WINDOW_TOOLTIP } from './DetachedTaskPlaceholder';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  bridge.openDetachedAgentTask.mockReset();
  bridge.closeDetachedAgentTask.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<DetachedTaskPlaceholder rootTaskId="root-1" taskTitle="**Quarterly** plan" />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const buttons = () => Array.from(container.querySelectorAll<HTMLButtonElement>('.detached-task-btn'));
const labeled = (label: string) => buttons().find(button => button.textContent === label)!;

describe('DetachedTaskPlaceholder', () => {
  it('names the task and says it is open in a separate window, with the two actions in order', () => {
    expect(container.textContent).toContain('Quarterly plan');
    expect(container.textContent).toContain('This task is open in a separate window.');
    expect(buttons().map(button => button.textContent)).toEqual(['Bring window to front', 'Return to this window']);
  });

  it('brings the window to the front without closing it', () => {
    act(() => labeled('Bring window to front').click());
    expect(bridge.openDetachedAgentTask).toHaveBeenCalledTimes(1);
    expect(bridge.openDetachedAgentTask).toHaveBeenCalledWith('root-1');
    expect(bridge.closeDetachedAgentTask).not.toHaveBeenCalled();
  });

  it('closes the separate window to return the task to this window', () => {
    act(() => labeled('Return to this window').click());
    expect(bridge.closeDetachedAgentTask).toHaveBeenCalledTimes(1);
    expect(bridge.closeDetachedAgentTask).toHaveBeenCalledWith('root-1');
    expect(bridge.openDetachedAgentTask).not.toHaveBeenCalled();
  });

  it('explains each button in an instant tooltip, and the return tooltip says the window closes', () => {
    expect(labeled('Bring window to front').title).toBe(BRING_TO_FRONT_TOOLTIP);
    expect(labeled('Return to this window').title).toBe(RETURN_TO_THIS_WINDOW_TOOLTIP);
    expect(RETURN_TO_THIS_WINDOW_TOOLTIP).toContain('Close the separate window');
    expect(buttons().every(button => button.hasAttribute('data-tooltip-instant'))).toBe(true);
  });

  it('draws plain outlined buttons, not the solid primary action button', () => {
    expect(buttons().every(button => !button.classList.contains('action-btn') && !button.classList.contains('primary'))).toBe(true);
  });
});
