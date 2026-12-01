// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import CaptureTranscript from './CaptureTranscript';

let container: HTMLElement;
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

function render(props: Parameters<typeof CaptureTranscript>[0]) {
  act(() => root.render(<CaptureTranscript {...props} />));
  return container.querySelector('.capture-transcript');
}

describe('CaptureTranscript', () => {
  it('shows the words that were heard', () => {
    const line = render({ words: 'schedule a meeting' });
    expect(line?.textContent).toBe('schedule a meeting');
    expect(line?.classList.contains('capture-transcript--idle')).toBe(false);
  });

  it('shows the idle prompt, marked idle, when nothing has been heard', () => {
    const line = render({ words: '' });
    expect(line?.textContent).toBe('Listening...');
    expect(line?.classList.contains('capture-transcript--idle')).toBe(true);
  });

  it('treats whitespace-only words as nothing heard', () => {
    expect(render({ words: '   ' })?.textContent).toBe('Listening...');
  });

  it('uses a caller-supplied idle prompt and keeps the host class for layout', () => {
    const line = render({ words: '', idleText: 'Say something', className: 'host-layout' });
    expect(line?.textContent).toBe('Say something');
    expect(line?.classList.contains('host-layout')).toBe(true);
  });

  it('does not trim the middle of the transcript or drop long text', () => {
    const long = 'word '.repeat(200).trim();
    expect(render({ words: `  ${long}  ` })?.textContent).toBe(long);
  });
});
