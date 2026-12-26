import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) } }));

import { installTranscriptionDragArea, isCompactWidgetHovered, TRANSCRIPTION_DRAG_AREA_CSS } from './transcriptionDragArea';

describe('installTranscriptionDragArea', () => {
  it('injects the drag styles and stops a double-click from zooming the widget when its page loads', () => {
    vi.useFakeTimers();
    let onLoaded: (windowId: string) => void = () => {};
    const win = {
      isDestroyed: () => false,
      isVisible: () => false,
      getBounds: () => ({ x: 0, y: 0, width: 142, height: 73 }),
      setFullScreenable: vi.fn(),
      webContents: { insertCSS: vi.fn(() => Promise.resolve('')), executeJavaScript: vi.fn(() => Promise.resolve()) },
    };
    const windowManager = {
      onPageLoaded: (callback: (windowId: string) => void) => {
        onLoaded = callback;
      },
      getWindowKind: () => 'transcriptionWidget',
      getRecord: () => ({ browserWindow: win }),
    };
    installTranscriptionDragArea(windowManager as never);
    onLoaded('w1');
    expect(win.setFullScreenable).toHaveBeenCalledWith(false);
    expect(win.webContents.insertCSS).toHaveBeenCalledWith(TRANSCRIPTION_DRAG_AREA_CSS);
    vi.useRealTimers();
  });
});

describe('TRANSCRIPTION_DRAG_AREA_CSS', () => {
  it('makes the compact widget surface a drag area and cuts its controls out', () => {
    expect(TRANSCRIPTION_DRAG_AREA_CSS).toMatch(/\.transcription-widget-window-frame--minimized \.basil-webkit-window-surface\s*\{[^}]*-webkit-app-region: drag/);
    expect(TRANSCRIPTION_DRAG_AREA_CSS).toMatch(/\.transcription-widget--minimized button[^{]*\{[^}]*-webkit-app-region: no-drag/);
  });

  it('puts no drag region on html or body, which would swallow clicks on the controls', () => {
    expect(TRANSCRIPTION_DRAG_AREA_CSS).not.toMatch(/(^|\n)\s*html[^{]*\{[^}]*-webkit-app-region/);
  });

  it('never gives the frame decoration layers any app region, since that stops the window from dragging at all', () => {
    expect(TRANSCRIPTION_DRAG_AREA_CSS).not.toContain('::before');
    expect(TRANSCRIPTION_DRAG_AREA_CSS).not.toContain('::after');
  });

  it('stops a drag from selecting the widget text', () => {
    expect(TRANSCRIPTION_DRAG_AREA_CSS).toMatch(/html:has\(\.transcription-widget--minimized\)[^{]*\{[^}]*user-select: none/);
  });
});

describe('isCompactWidgetHovered', () => {
  const bounds = { x: 100, y: 100, width: 142, height: 73 };

  it('is true inside a compact window and false at its right and bottom edges', () => {
    expect(isCompactWidgetHovered(bounds, { x: 120, y: 120 })).toBe(true);
    expect(isCompactWidgetHovered(bounds, { x: 242, y: 120 })).toBe(false);
    expect(isCompactWidgetHovered(bounds, { x: 120, y: 173 })).toBe(false);
  });

  it('is false for the expanded widget', () => {
    expect(isCompactWidgetHovered({ ...bounds, width: 426 }, { x: 120, y: 120 })).toBe(false);
  });
});
