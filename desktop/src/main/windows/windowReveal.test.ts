import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WindowRevealGate } from './windowReveal';
import { StartupLoadingDismissal } from '../app/startupLoadingDismissal';
import { isCompactWidgetHovered } from '../transcription/transcriptionDragArea';

vi.mock('electron', () => ({ screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) } }));

function fakeWindow() {
  let opacity = 1;
  return {
    setOpacity: vi.fn((value: number) => (opacity = value)),
    isDestroyed: () => false,
    get opacity() {
      return opacity;
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('WindowRevealGate', () => {
  it('keeps a board window transparent through renderer ready and fades it in once its theme is applied', () => {
    const gate = new WindowRevealGate();
    const win = fakeWindow();
    gate.hideUntilReady('board', win as never, true);
    expect(win.opacity).toBe(0);
    gate.rendererReady('board');
    vi.advanceTimersByTime(300);
    expect(win.opacity).toBe(0);
    gate.themeApplied('board');
    vi.advanceTimersByTime(300);
    expect(win.opacity).toBe(1);
  });

  it('reveals other drawn-in windows once their renderer is ready', () => {
    const gate = new WindowRevealGate();
    const win = fakeWindow();
    gate.hideUntilReady('settings', win as never, false);
    gate.rendererReady('settings');
    vi.advanceTimersByTime(300);
    expect(win.opacity).toBe(1);
  });

  it('never leaves a window invisible when its page does not report in', () => {
    const gate = new WindowRevealGate();
    const win = fakeWindow();
    gate.hideUntilReady('silent', win as never, true);
    vi.advanceTimersByTime(1_500 + 300);
    expect(win.opacity).toBe(1);
  });
});

describe('StartupLoadingDismissal', () => {
  it('stays up for the minimum time after drawing in, even when startup finishes first', () => {
    const close = vi.fn();
    const dismissal = new StartupLoadingDismissal(close, 2_000);
    dismissal.complete();
    expect(close).not.toHaveBeenCalled();
    dismissal.markDrawnIn();
    vi.advanceTimersByTime(1_999);
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('closes as soon as startup finishes when it has been up long enough', () => {
    const close = vi.fn();
    const dismissal = new StartupLoadingDismissal(close, 2_000);
    dismissal.markDrawnIn();
    vi.advanceTimersByTime(5_000);
    dismissal.complete();
    expect(close).toHaveBeenCalledTimes(1);
    expect(dismissal.isDone).toBe(true);
  });

  it('closes after the failsafe when the splash never reports drawing in', () => {
    const close = vi.fn();
    const dismissal = new StartupLoadingDismissal(close, 2_000, () => Date.now(), 15_000);
    dismissal.complete();
    vi.advanceTimersByTime(15_000);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('isCompactWidgetHovered', () => {
  const compact = { x: 100, y: 100, width: 142, height: 73 };
  it('is hovered anywhere over the compact widget, including its edges and processing bubble', () => {
    expect(isCompactWidgetHovered(compact, { x: 101, y: 101 })).toBe(true);
    expect(isCompactWidgetHovered(compact, { x: 241, y: 172 })).toBe(true);
    expect(isCompactWidgetHovered(compact, { x: 170, y: 136 })).toBe(true);
  });
  it('is not hovered outside the widget or when the widget is expanded', () => {
    expect(isCompactWidgetHovered(compact, { x: 99, y: 136 })).toBe(false);
    expect(isCompactWidgetHovered({ ...compact, width: 426 }, { x: 170, y: 136 })).toBe(false);
  });
});
