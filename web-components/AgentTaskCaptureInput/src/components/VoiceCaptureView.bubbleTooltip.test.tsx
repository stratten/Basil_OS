// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import VoiceCaptureView from './VoiceCaptureView';
import { baseVoiceSnapshot, voiceProcessingSnapshot, voiceRecordingSnapshot } from '../fixtures/captureFixtures';

vi.mock('../../../shared/bubble/AnimatedBubble', () => ({
  default: ({ title }: { title?: string }) => <canvas data-testid="animated-bubble" title={title} />,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  window.webkit = { messageHandlers: { agentTaskCaptureBridge: { postMessage: vi.fn() } } };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

function render(snapshot: Parameters<typeof VoiceCaptureView>[0]['snapshot']) {
  act(() => {
    root.render(<VoiceCaptureView snapshot={snapshot} selectedModelId={null} onModelChange={vi.fn()} />);
  });
}

describe('VoiceCaptureView bubble state tooltip', () => {
  const tooltip = () => container.querySelector('.voice-capture-body__bubble-wrap')?.getAttribute('title');

  it('describes the current state in a tooltip on the bubble and shows no standing note', () => {
    const states: Array<[Parameters<typeof render>[0], string]> = [
      [voiceRecordingSnapshot, 'Recording: your microphone is open.'],
      [voiceProcessingSnapshot, 'Not recording: your microphone is off.'],
      [baseVoiceSnapshot(), 'Ready: not recording yet.'],
    ];
    for (const [snapshot, expected] of states) {
      render(snapshot);

      expect(tooltip()).toBe(expected);
      expect(container.querySelector('[data-testid="animated-bubble"]')?.getAttribute('title')).toBe(expected);
      expect(container.querySelector('.voice-capture-body__recording-note')).toBeNull();
      expect(container.textContent).not.toContain('Red means');
    }
  });

  it('keeps a failure message readable and does not call it recording', () => {
    render(baseVoiceSnapshot({ statusMessage: 'Microphone in use by Zoom. Switch to text entry or finish that recording.' }));

    expect(container.querySelector('.voice-capture-body__status')?.textContent).toContain('Microphone in use by Zoom');
    expect(container.querySelector('.voice-capture-body__recording-note')).toBeNull();
  });
});
