import type { BrowserWindow } from 'electron';
import { interpolateRect, type Rect } from '../../shared/windowCollapseGeometry';

interface ActiveGlide {
  from: Rect;
  to: Rect;
  startMs: number;
  durationMs: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Animated window frame changes, one at a time per window; a new one replaces the one in flight. */
export class WindowGlides {
  private readonly active = new Map<string, ActiveGlide>();

  cancel(windowId: string): void {
    const glide = this.active.get(windowId);
    if (glide?.timer) clearTimeout(glide.timer);
    this.active.delete(windowId);
  }

  glide(windowId: string, win: BrowserWindow, target: Rect, durationMs: number): void {
    this.cancel(windowId);
    if (durationMs <= 0) {
      win.setBounds(target, false);
      return;
    }
    if (process.platform === 'darwin') {
      // AppKit's own animated `setFrame:display:animate:` moves the frame without script-driven jitter.
      win.setBounds(target, true);
      return;
    }
    const glide: ActiveGlide = { from: win.getBounds(), to: target, startMs: performance.now(), durationMs, timer: null };
    this.active.set(windowId, glide);
    const step = () => {
      if (win.isDestroyed() || this.active.get(windowId) !== glide) return;
      const progress = Math.min(1, (performance.now() - glide.startMs) / glide.durationMs);
      win.setBounds(interpolateRect(glide.from, glide.to, progress), false);
      if (progress < 1) glide.timer = setTimeout(step, 16);
      else this.active.delete(windowId);
    };
    glide.timer = setTimeout(step, 16);
  }
}
