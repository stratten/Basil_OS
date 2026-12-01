// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import VoiceCaptureView from './VoiceCaptureView';
import { baseVoiceSnapshot, voiceProcessingSnapshot, voiceRecordingSnapshot } from '../fixtures/captureFixtures';

vi.mock('../../../shared/bubble/AnimatedBubble', () => ({
  default: () => <canvas data-testid="animated-bubble" />,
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

describe('VoiceCaptureView recording note', () => {
  it('says the red bubble means recording while the microphone is open, in the text and the tooltip', () => {
    render(voiceRecordingSnapshot);

    expect(container.querySelector('.voice-capture-body__recording-note')?.textContent).toBe('Red means recording.');
    expect(container.querySelector('.voice-capture-body__bubble-wrap')?.getAttribute('title')).toContain('microphone is recording');
  });

  it('shows no recording note when the microphone is not open', () => {
    for (const snapshot of [baseVoiceSnapshot(), voiceProcessingSnapshot]) {
      render(snapshot);

      expect(container.querySelector('.voice-capture-body__recording-note')).toBeNull();
      expect(container.querySelector('.voice-capture-body__bubble-wrap')?.getAttribute('title')).toBeNull();
    }
  });

  it('keeps a failure message readable and does not call it recording', () => {
    render(baseVoiceSnapshot({ statusMessage: 'Microphone in use by Zoom. Switch to text entry or finish that recording.' }));

    expect(container.querySelector('.voice-capture-body__status')?.textContent).toContain('Microphone in use by Zoom');
    expect(container.querySelector('.voice-capture-body__recording-note')).toBeNull();
  });
});
