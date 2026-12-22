import { screen, type BrowserWindow, type Rectangle } from 'electron';

/** A resize burst (a glide or a drag) is reported once when it starts and once when it settles. */
const RESIZE_SETTLE_MS = 150;

/** Local wall-clock time to the millisecond, the clock Chromium's own log lines use, so host window events line up with GPU-process errors in the same log. */
export function traceClock(date: Date = new Date()): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/** The window's size in points and in device pixels; GPU errors report the pixel size of the window's buffer. */
export function formatWindowSize(bounds: Pick<Rectangle, 'width' | 'height'>, scaleFactor: number): string {
  const pixels = `${Math.round(bounds.width * scaleFactor)}x${Math.round(bounds.height * scaleFactor)}px`;
  return `${bounds.width}x${bounds.height}pt (${pixels})`;
}

/** Diagnostics only: a window that cannot be described is logged as such rather than breaking the caller. */
export function describeWindow(win: BrowserWindow): string {
  try {
    if (win.isDestroyed()) return 'destroyed';
    const bounds = win.getBounds();
    const scaleFactor = screen.getDisplayMatching(bounds).scaleFactor;
    return `${formatWindowSize(bounds, scaleFactor)} opacity=${win.getOpacity().toFixed(2)} visible=${win.isVisible()}`;
  } catch {
    return 'unavailable';
  }
}

export function traceWindow(windowId: string, event: string, detail?: string): void {
  // eslint-disable-next-line no-console
  console.info(`[BasilDesktop:${windowId}] ${traceClock()} ${event}${detail ? ` ${detail}` : ''}`);
}

/** Logs the events that decide when a window's buffer is first presented and when it changes size: created, shown, first paint, resized, hidden, closed. */
export function attachWindowTrace(windowId: string, win: BrowserWindow): void {
  traceWindow(windowId, 'window created', describeWindow(win));
  win.on('show', () => traceWindow(windowId, 'window shown', describeWindow(win)));
  win.on('hide', () => traceWindow(windowId, 'window hidden', describeWindow(win)));
  win.once('ready-to-show', () => traceWindow(windowId, 'first paint', describeWindow(win)));
  let settle: NodeJS.Timeout | null = null;
  win.on('resize', () => {
    if (settle) clearTimeout(settle);
    else traceWindow(windowId, 'resize started', describeWindow(win));
    settle = setTimeout(() => {
      settle = null;
      traceWindow(windowId, 'resize settled', describeWindow(win));
    }, RESIZE_SETTLE_MS);
  });
  win.on('closed', () => {
    if (settle) clearTimeout(settle);
    traceWindow(windowId, 'window closed');
  });
}
