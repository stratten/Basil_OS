// @vitest-environment jsdom

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import InlineCapture from './InlineCapture';
import type { CaptureStateMessage } from '../types';
import { __resetFollowUpCaptureReferencesForTests, publishFollowUpCaptureReferences } from '../store/followUpCaptureReferencesStore';
import {
  cancelFollowUpCapture,
  cancelNewAgentTaskCapture,
  removeFollowUpCaptureReference,
  stopFollowUpCapture,
  stopNewAgentTaskCapture,
  stopRefinementRecording,
} from '../services/bridge';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../services/bridge', () => ({
  stopFollowUpCapture: vi.fn(),
  cancelFollowUpCapture: vi.fn(),
  removeFollowUpCaptureReference: vi.fn(),
  stopNewAgentTaskCapture: vi.fn(),
  cancelNewAgentTaskCapture: vi.fn(),
  stopRefinementRecording: vi.fn(),
}));

// The component now reads the live meter level from the shared store instead
// of `captureState.audioLevel` (see captureMeterStore.ts), so tests control
// the level through this mock rather than the CaptureStateMessage fixture.
const { useCaptureMeter } = vi.hoisted(() => ({
  useCaptureMeter: vi.fn(() => 0),
}));

vi.mock('../store/captureMeterStore', () => ({
  useCaptureMeter,
}));

// Spies on the audioLevel AnimatedBubble actually receives, while still
// rendering the real component underneath so the existing canvas-vs-svg
// regression assertions below keep exercising real markup.
const { animatedBubbleProps } = vi.hoisted(() => ({
  animatedBubbleProps: vi.fn(),
}));

vi.mock('../../../shared/bubble/AnimatedBubble', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/bubble/AnimatedBubble')>();
  const RealAnimatedBubble = actual.default;
  return {
    ...actual,
    default: (props: Parameters<typeof RealAnimatedBubble>[0]) => {
      animatedBubbleProps(props);
      return <RealAnimatedBubble {...props} />;
    },
  };
});

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  useCaptureMeter.mockReset();
  useCaptureMeter.mockReturnValue(0);
  animatedBubbleProps.mockClear();
  __resetFollowUpCaptureReferencesForTests();
  vi.mocked(removeFollowUpCaptureReference).mockClear();
  vi.restoreAllMocks();
});

function render(captureState: CaptureStateMessage) {
  act(() => {
    root = createRoot(container);
    root.render(<InlineCapture captureState={captureState} />);
  });
}

describe('InlineCapture', () => {
  it('renders nothing when not capturing (regression: existing early-return guard)', () => {
    render({ type: 'followUp', isCapturing: false, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
    expect(container.innerHTML).toBe('');
  });

  it('renders an animated bubble canvas instead of the static mic glyph while capturing (Finding F1 repair)', () => {
    render({ type: 'followUp', isCapturing: true, wordsDetected: 'schedule a meeting', audioLevel: 0.4, silenceProgress: 0 });
    const mic = container.querySelector('.inline-capture-bubble');
    expect(mic).not.toBeNull();
    expect(mic!.querySelector('canvas')).not.toBeNull();
    expect(mic!.querySelector('svg')).toBeNull();
  });

  it('reads the live level from the shared capture-meter store rather than the captureState field (Package 1 regression)', () => {
    useCaptureMeter.mockReturnValue(0.75);
    // captureState.audioLevel is deliberately different from the store's
    // mocked value -- if the component regressed to reading the field
    // directly, this assertion would fail.
    render({ type: 'followUp', isCapturing: true, wordsDetected: '', audioLevel: 0.1, silenceProgress: 0 });

    expect(animatedBubbleProps).toHaveBeenCalledWith(
      expect.objectContaining({ audioLevel: 0.75 }),
    );
  });

  it('renders the follow-up/new-task/refinement labels unchanged (regression check)', () => {
    render({ type: 'followUp', isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
    expect(container.textContent).toContain('Listening for follow-up...');

    render({ type: 'newAgentTask', isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
    expect(container.textContent).toContain('Recording new task...');

    render({ type: 'refinement', isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
    expect(container.textContent).toContain('Recording refinement...');
  });

  it('keeps one transcript line that reads "Listening..." until words arrive, then shows them', () => {
    render({ type: 'followUp', isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
    const idle = container.querySelector('.inline-capture-transcript');
    expect(idle?.textContent).toBe('Listening...');
    expect(idle?.classList.contains('capture-transcript--idle')).toBe(true);

    act(() => {
      root.render(<InlineCapture captureState={{ type: 'followUp', isCapturing: true, wordsDetected: 'schedule a meeting', audioLevel: 0, silenceProgress: 0 }} />);
    });
    const heard = container.querySelector('.inline-capture-transcript');
    expect(heard?.textContent).toBe('schedule a meeting');
    expect(heard?.classList.contains('capture-transcript--idle')).toBe(false);
    expect(container.querySelectorAll('.inline-capture-transcript')).toHaveLength(1);
  });

  it('sizes the bubble to 28px so the ring can wrap it', () => {
    render({ type: 'followUp', isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
    expect(animatedBubbleProps).toHaveBeenCalledWith(expect.objectContaining({ size: 28, mode: 'audioResponsive' }));
  });

  it('tells a follow-up recording to pause to send, and stops saying so once the countdown starts', () => {
    render({ type: 'followUp', isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
    expect(container.querySelector('.inline-capture-hint')?.textContent).toBe('pause to send');

    act(() => {
      root.render(<InlineCapture captureState={{ type: 'followUp', isCapturing: true, wordsDetected: 'hello', audioLevel: 0, silenceProgress: 1.2 }} />);
    });
    expect(container.querySelector('.inline-capture-hint')).toBeNull();
  });

  it('shows no pause hint on a new-task or refinement recording, which never end on their own', () => {
    render({ type: 'newAgentTask', isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
    expect(container.querySelector('.inline-capture-hint')).toBeNull();
  });

  it('sends through an icon-only button that matches the composer send button and names itself in a tooltip', () => {
    render({ type: 'followUp', isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
    const send = container.querySelector<HTMLButtonElement>('button.rich-text-composer-send-button');
    expect(send).not.toBeNull();
    expect(send!.getAttribute('title')).toBe('Send follow-up');
    expect(send!.getAttribute('aria-label')).toBe('Send');
    expect(send!.textContent).toBe('');
    expect(container.querySelector('.done-btn')).toBeNull();
    act(() => send!.click());
    expect(stopFollowUpCapture).toHaveBeenCalledTimes(1);
    expect(cancelFollowUpCapture).not.toHaveBeenCalled();
  });

  it('routes send and cancel to the bridge call for each capture type', () => {
    const cases = [
      { type: 'followUp', sendTitle: 'Send follow-up', send: stopFollowUpCapture, cancel: cancelFollowUpCapture },
      { type: 'newAgentTask', sendTitle: 'Send task', send: stopNewAgentTaskCapture, cancel: cancelNewAgentTaskCapture },
      { type: 'refinement', sendTitle: 'Send refinement', send: stopRefinementRecording, cancel: stopRefinementRecording },
    ] as const;
    for (const { type, sendTitle, send, cancel } of cases) {
      vi.mocked(send).mockClear();
      vi.mocked(cancel).mockClear();
      render({ type, isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
      const sendButton = container.querySelector<HTMLButtonElement>('button.rich-text-composer-send-button');
      expect(sendButton?.getAttribute('title')).toBe(sendTitle);
      act(() => sendButton!.click());
      expect(send).toHaveBeenCalledTimes(1);

      vi.mocked(send).mockClear();
      const cancelButton = container.querySelector<HTMLButtonElement>('button.text-followup-action-btn');
      expect(cancelButton?.textContent).toBe('Cancel');
      act(() => cancelButton!.click());
      expect(cancel).toHaveBeenCalledTimes(1);
      act(() => root.unmount());
    }
    root = createRoot(container);
  });

  it('never renders italic styling for the live transcript', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const cardCss = readFileSync(resolve(here, '../styles/components/input-and-followup.css'), 'utf8');
    const transcriptCss = readFileSync(resolve(here, '../../../shared/capture/capture-transcript.css'), 'utf8');
    expect(cardCss).not.toMatch(/font-style:\s*italic/);
    expect(transcriptCss).toMatch(/font-style:\s*normal/);
  });

  it('lists the files dropped during a follow-up recording and removes one by its position', () => {
    render({ type: 'followUp', isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
    expect(container.querySelector('.attachment-list')).toBeNull();

    act(() => publishFollowUpCaptureReferences(['/tmp/report.pdf', '/tmp/notes']));
    const rows = container.querySelectorAll('.attachment-list__row');
    expect(rows).toHaveLength(2);
    expect(container.textContent).toContain('report.pdf');

    const removeButtons = container.querySelectorAll<HTMLButtonElement>('.attachment-list__row button[aria-label^="Remove"]');
    act(() => removeButtons[1].click());
    expect(removeFollowUpCaptureReference).toHaveBeenCalledWith(1);
  });

  it('wraps a follow-up recording in the drop zone so a drag highlights it', () => {
    render({ type: 'followUp', isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
    const zone = container.querySelector('.inline-capture.attachment-drop-zone');
    expect(zone).not.toBeNull();
    act(() => {
      zone!.dispatchEvent(new Event('dragenter', { bubbles: true }));
    });
    expect(container.querySelector('.attachment-drop-overlay')).not.toBeNull();
  });

  it('never shows follow-up attachments on a new-task or refinement recording', () => {
    act(() => publishFollowUpCaptureReferences(['/tmp/report.pdf']));
    render({ type: 'newAgentTask', isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 0 });
    expect(container.querySelector('.attachment-list')).toBeNull();
    expect(container.querySelector('.attachment-drop-zone')).toBeNull();
  });

  it('draws the end-of-speech countdown ring around the mic bubble and says the follow-up is finishing', () => {
    render({ type: 'followUp', isCapturing: true, wordsDetected: 'schedule a meeting', audioLevel: 0.2, silenceProgress: 1.4 });

    expect(container.querySelector('.inline-capture-bubble svg circle')).not.toBeNull();
    expect(container.textContent).toContain('Finishing follow-up...');
    expect(container.textContent).not.toContain('Listening for follow-up...');
  });

  it('draws no ring and keeps the listening label when no countdown is running', () => {
    render({ type: 'followUp', isCapturing: true, wordsDetected: 'schedule a meeting', audioLevel: 0.2, silenceProgress: 0 });

    expect(container.querySelector('.inline-capture-bubble svg')).toBeNull();
    expect(container.textContent).toContain('Listening for follow-up...');
  });

  it('never draws more than a full ring for a countdown value above the backend countdown', () => {
    render({ type: 'followUp', isCapturing: true, wordsDetected: '', audioLevel: 0, silenceProgress: 99 });

    const circle = container.querySelector('.inline-capture-bubble svg circle');
    expect(circle).not.toBeNull();
    expect(Number(circle!.getAttribute('stroke-dashoffset'))).toBeGreaterThanOrEqual(0);
  });
});
