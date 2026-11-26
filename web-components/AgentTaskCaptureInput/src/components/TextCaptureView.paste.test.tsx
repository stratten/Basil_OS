// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import TextCaptureView from './TextCaptureView';
import type { CaptureInputMessage } from '../types';
import { baseTextSnapshot } from '../fixtures/captureFixtures';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../services/api', () => ({
  getReasoningModels: vi.fn().mockResolvedValue({ models: [], current_model: 'local-qwen-3.5' }),
  isApiReady: () => true,
}));

let container: HTMLElement;
let root: Root;
let postMessage: Mock<(message: CaptureInputMessage) => void>;

beforeEach(() => {
  postMessage = vi.fn<(message: CaptureInputMessage) => void>();
  window.webkit = { messageHandlers: { agentTaskCaptureBridge: { postMessage } } };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<TextCaptureView snapshot={baseTextSnapshot()} selectedModelId="local-qwen-3.5" onModelChange={() => undefined} />);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function editor(): HTMLElement {
  return container.querySelector('[role="textbox"]') as HTMLElement;
}

function paste(files: File[]) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files, getData: () => '' } });
  act(() => {
    editor().dispatchEvent(event);
  });
  return event;
}

describe('TextCaptureView pasted images', () => {
  it('sends a pasted image to native to attach as a file, not into the request text', async () => {
    const event = paste([new File([new Uint8Array(4)], 'shot.png', { type: 'image/png' })]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(event.defaultPrevented).toBe(true);
    const sent = postMessage.mock.calls.map(([message]) => message).find((message) => message.type === 'savePastedImages');
    expect(sent).toBeDefined();
    expect(sent?.type === 'savePastedImages' && sent.dataUrls[0]).toMatch(/^data:image\/png;base64,/);
    expect(editor().querySelector('img')).toBeNull();
  });

  it('leaves a text-only paste to the request box', () => {
    const event = paste([]);

    expect(event.defaultPrevented).toBe(false);
    expect(postMessage.mock.calls.some(([message]) => message.type === 'savePastedImages')).toBe(false);
  });

  it('shows a message and sends nothing when too many images are pasted', () => {
    paste(Array.from({ length: 11 }, () => new File([new Uint8Array(4)], 'shot.png', { type: 'image/png' })));

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('You can paste up to 10 images at once.');
    expect(postMessage.mock.calls.some(([message]) => message.type === 'savePastedImages')).toBe(false);
  });
});
