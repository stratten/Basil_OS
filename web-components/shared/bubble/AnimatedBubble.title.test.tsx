// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import AnimatedBubble, { BUBBLE_MODE_TITLES, type BubbleMode } from './AnimatedBubble';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement | null = null;
let root: Root | null = null;

function canvasFor(props: { mode: BubbleMode; title?: string }): HTMLCanvasElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(<AnimatedBubble size={44} baseColor="#000000" accentColor="#ffffff" {...props} />);
  });
  return host.querySelector('canvas') as HTMLCanvasElement;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = null;
  root = null;
});

describe('AnimatedBubble hover tooltip', () => {
  it.each(Object.keys(BUBBLE_MODE_TITLES) as BubbleMode[])('describes the %s mode by default', (mode) => {
    expect(canvasFor({ mode }).getAttribute('title')).toBe(BUBBLE_MODE_TITLES[mode]);
  });

  it('prefers a surface-specific title over the mode default', () => {
    expect(canvasFor({ mode: 'processing', title: 'Not recording: your microphone is off.' }).getAttribute('title')).toBe(
      'Not recording: your microphone is off.',
    );
  });

  it('shows no tooltip when the surface passes an empty title', () => {
    expect(canvasFor({ mode: 'processing', title: '' }).hasAttribute('title')).toBe(false);
  });
});
