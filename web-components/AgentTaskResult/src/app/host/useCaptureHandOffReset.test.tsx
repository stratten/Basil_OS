// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CaptureStateMessage } from '../../types';
import { useCaptureHandOffReset } from './useCaptureHandOffReset';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const submittedState: CaptureStateMessage = {
  type: 'followUp',
  isCapturing: false,
  wordsDetected: '',
  audioLevel: 0,
  silenceProgress: 0,
  submitted: true,
};

let container: HTMLElement;
let root: Root;
let latest: CaptureStateMessage | null;
let setState: (value: CaptureStateMessage | null) => void;

function Probe({ isProcessing, taskId }: { isProcessing: boolean; taskId: string | undefined }) {
  const [state, set] = useState<CaptureStateMessage | null>(null);
  setState = set;
  latest = state;
  useCaptureHandOffReset(state, set, isProcessing, taskId);
  return null;
}

function render(isProcessing: boolean, taskId: string | undefined) {
  act(() => {
    root.render(<Probe isProcessing={isProcessing} taskId={taskId} />);
  });
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  latest = null;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('useCaptureHandOffReset', () => {
  it('keeps the submitted hand-off while the displayed task is not running', () => {
    render(false, 'task-1');
    act(() => setState(submittedState));

    expect(latest?.submitted).toBe(true);
  });

  it('clears the hand-off once the displayed task is running', () => {
    render(false, 'task-1');
    act(() => setState(submittedState));
    render(true, 'task-1');

    expect(latest).toBeNull();
  });

  it('clears the hand-off when the window moves to another task, so a turn that never registers leaves no ring', () => {
    render(false, 'task-1');
    act(() => setState(submittedState));
    render(false, 'task-2');

    expect(latest).toBeNull();
  });

  it('leaves a live recording and a canceled recording alone', () => {
    render(true, 'task-1');
    const recording: CaptureStateMessage = { ...submittedState, isCapturing: true, submitted: undefined, silenceProgress: 1.2 };
    act(() => setState(recording));
    expect(latest).toEqual(recording);

    const canceled: CaptureStateMessage = { ...submittedState, submitted: false };
    act(() => setState(canceled));
    render(true, 'task-1');
    expect(latest).toEqual(canceled);
  });

  it('clears a hand-off that arrives while the displayed task is already running, since the ordinary processing bubble covers it', () => {
    render(true, 'task-1');
    act(() => setState(submittedState));

    expect(latest).toBeNull();
  });
});
