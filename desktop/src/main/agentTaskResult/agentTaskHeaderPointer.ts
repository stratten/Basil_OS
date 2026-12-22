import { screen, type WebContents } from 'electron';
import type { Rect } from '../../shared/windowCollapseGeometry';
import type { WindowManager } from '../windows/windowManager';

const POINTER_POLL_MS = 50;

/** The page event the task header listens for (see useNativeHeaderPointer in AgentTaskResult). */
export const AGENT_TASK_POINTER_EVENT = 'basilAgentTaskNativePointer';

/**
 * Where a screen-coordinate pointer is within a window's content area, in the page's CSS pixels, or null when it is outside the window.
 * The window's right and bottom edges are outside, the way a hit test treats them. The zoom factor converts the window's device-independent units to CSS pixels.
 */
export function pointerInWindowContent(contentBounds: Rect, pointer: { x: number; y: number }, zoomFactor = 1): { x: number; y: number } | null {
  const inside =
    pointer.x >= contentBounds.x &&
    pointer.x < contentBounds.x + contentBounds.width &&
    pointer.y >= contentBounds.y &&
    pointer.y < contentBounds.y + contentBounds.height;
  if (!inside) return null;
  const zoom = zoomFactor > 0 ? zoomFactor : 1;
  return { x: (pointer.x - contentBounds.x) / zoom, y: (pointer.y - contentBounds.y) / zoom };
}

/** Every kind of window or embedded view that shows a task header: the standalone window, the one embedded in the Board, and the detached one. */
const TASK_HEADER_WINDOW_KINDS: ReadonlySet<string> = new Set(['agentTaskResult', 'detachedAgentTaskResult']);

/**
 * The task header is a window-drag area, and Chromium delivers no mouse events to the page over a `-webkit-app-region: drag` area, so the page cannot see the pointer over most of its own header and CSS `:hover` only works on the controls cut out of it.
 * Like the compact transcription widget, the host watches the pointer against each task page and tells the page where it is. The page compares that with the header's measured rectangle, so Archive, Delete, Pause and Stop appear whenever any part of the header is hovered. The page is told only when the position changes, and once when the pointer leaves the page.
 * A task page is tracked wherever it lives, as its own window or embedded in the Board, and by its own web contents, so a page that is closed and opened again is picked up rather than skipped.
 */
export function installAgentTaskHeaderPointer(windowManager: WindowManager): void {
  const trackers = new Map<string, { timer: NodeJS.Timeout; contents: WebContents }>();
  windowManager.onPageLoaded((windowId) => {
    const kind = windowManager.getWindowKind(windowId);
    if (!kind || !TASK_HEADER_WINDOW_KINDS.has(kind)) return;
    const contents = windowManager.webContentsFor(windowId);
    if (!contents || contents.isDestroyed()) return;
    const existing = trackers.get(windowId);
    if (existing?.contents === contents) return;
    if (existing) clearInterval(existing.timer);
    let last: { x: number; y: number } | null = null;
    const timer = setInterval(() => {
      if (contents.isDestroyed()) {
        clearInterval(timer);
        if (trackers.get(windowId)?.timer === timer) trackers.delete(windowId);
        return;
      }
      const bounds = windowManager.contentScreenBoundsFor(windowId);
      const next = bounds ? pointerInWindowContent(bounds, screen.getCursorScreenPoint(), contents.getZoomFactor()) : null;
      if (next === null && last === null) return;
      if (next !== null && last !== null && next.x === last.x && next.y === last.y) return;
      last = next;
      void contents
        .executeJavaScript(`window.dispatchEvent(new CustomEvent('${AGENT_TASK_POINTER_EVENT}', { detail: ${JSON.stringify(next)} }));`, true)
        .catch(() => {});
    }, POINTER_POLL_MS);
    trackers.set(windowId, { timer, contents });
  });
}
