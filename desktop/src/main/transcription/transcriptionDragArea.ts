import { screen } from 'electron';
import type { Rect } from '../../shared/windowCollapseGeometry';
import type { WindowManager } from '../windows/windowManager';

/**
 * Port of `TranscriptionDragAreaView`. In the compact widget the whole window drags except the corner controls, which stay clickable even while hidden, and hovering the widget reveals them through `basilTranscriptionNativeHover`. The expanded widget's header already drags through `.window-move-host`.
 * The window frame's `::before` and `::after` decoration layers cover the whole widget and, being generated content, come after the controls in document order. Left as drag regions they are applied after the controls' `no-drag` cut-outs and put the drag area back over every control, so clicks did nothing and a double-click zoomed the window to the bottom left. They are switched to `none` so they take no part in drag-region resolution.
 */
export const TRANSCRIPTION_DRAG_AREA_CSS = `
  html:has(.transcription-widget--minimized),
  html:has(.transcription-widget--minimized) body {
    -webkit-app-region: drag;
    user-select: none;
  }
  .transcription-widget--minimized button,
  .transcription-widget--minimized .transcription-widget__mini-picker,
  .transcription-widget--minimized .transcription-widget__error-badge {
    -webkit-app-region: no-drag;
  }
  html:has(.transcription-widget--minimized) .basil-webkit-window-frame::before,
  html:has(.transcription-widget--minimized) .basil-webkit-window-frame::after {
    -webkit-app-region: none;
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
 * Chromium delivers no mouse events to the page over a `-webkit-app-region: drag` area, which is the whole compact widget, so the page cannot see the pointer anywhere but the controls. Like Swift's tracking area, the host watches the pointer against the window and tells the page, so hovering anywhere on the compact widget reveals its controls.
 */
export function installTranscriptionDragArea(windowManager: WindowManager): void {
  const trackers = new Map<string, NodeJS.Timeout>();
  windowManager.onPageLoaded((windowId) => {
    if (windowManager.getWindowKind(windowId) !== 'transcriptionWidget') return;
    const win = windowManager.getRecord(windowId)?.browserWindow;
    if (!win || win.isDestroyed()) return;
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
