import { screen } from 'electron';
import type { Rect } from '../../shared/windowCollapseGeometry';
import type { WindowManager } from '../windows/windowManager';

/**
 * Port of `TranscriptionDragAreaView`. In the compact widget the whole window drags except the corner controls, which stay clickable even while hidden, and hovering the widget reveals them through `basilTranscriptionNativeHover`. The expanded widget's header already drags through `.window-move-host`.
 * The drag region sits on the frame's `.basil-webkit-window-surface`, not on `html` or `body`. Chromium does not cut a `no-drag` control out of a drag region declared on an ancestor of that overflow-clipped surface, so a region on `html` or `body` swallows every click on the controls. The frame's `::before` and `::after` decoration layers must never be given an `-webkit-app-region` of any kind, including `none`: declaring one on them stops Chromium from starting a drag from anywhere in the window, which is why the compact widget could not be moved.
 */
export const TRANSCRIPTION_DRAG_AREA_CSS = `
  html:has(.transcription-widget--minimized),
  html:has(.transcription-widget--minimized) body {
    user-select: none;
  }
  .transcription-widget-window-frame--minimized .basil-webkit-window-surface {
    -webkit-app-region: drag;
  }
  .transcription-widget--minimized button,
  .transcription-widget--minimized .transcription-widget__mini-picker,
  .transcription-widget--minimized .transcription-widget__error-badge {
    -webkit-app-region: no-drag;
  }
`;

/** `TranscriptionDragAreaView`'s compact widget: a window 240 points wide or less. */
const COMPACT_MAX_WIDTH = 240;
const HOVER_POLL_MS = 50;

export function isCompactWidgetHovered(bounds: Rect, pointer: { x: number; y: number }): boolean {
  if (bounds.width > COMPACT_MAX_WIDTH) return false;
  return pointer.x >= bounds.x && pointer.x < bounds.x + bounds.width && pointer.y >= bounds.y && pointer.y < bounds.y + bounds.height;
}

/**
 * Like Swift's tracking area, the host watches the pointer against the window and tells the page, so hovering anywhere on the compact widget reveals its controls, including over the parts of the widget that hold no control.
 */
export function installTranscriptionDragArea(windowManager: WindowManager): void {
  const trackers = new Map<string, NodeJS.Timeout>();
  windowManager.onPageLoaded((windowId) => {
    if (windowManager.getWindowKind(windowId) !== 'transcriptionWidget') return;
    const win = windowManager.getRecord(windowId)?.browserWindow;
    if (!win || win.isDestroyed()) return;
    // A double-click on a drag region zooms the window, which sends this fixed-size widget to the bottom left of the screen. macOS does not zoom a window that cannot go full screen, and a floating widget never should.
    win.setFullScreenable(false);
    void win.webContents.insertCSS(TRANSCRIPTION_DRAG_AREA_CSS).catch(() => {});
    if (trackers.has(windowId)) return;
    let hovered = false;
    const timer = setInterval(() => {
      if (win.isDestroyed()) {
        clearInterval(timer);
        trackers.delete(windowId);
        return;
      }
      const next = win.isVisible() && isCompactWidgetHovered(win.getBounds(), screen.getCursorScreenPoint());
      if (next === hovered) return;
      hovered = next;
      void win.webContents
        .executeJavaScript(`window.dispatchEvent(new CustomEvent('basilTranscriptionNativeHover', { detail: ${next} }));`, true)
        .catch(() => {});
    }, HOVER_POLL_MS);
    trackers.set(windowId, timer);
  });
}
