import type { BrowserWindow } from 'electron';
import { describeWindow, traceWindow } from './windowTrace';

const FADE_DURATION_MS = 250;
const FADE_STEP_MS = 16;
/** Only for a page that never reports in; a window must not stay invisible. */
const REVEAL_FAILSAFE_MS = 1_500;

interface PendingReveal {
  win: BrowserWindow;
  waitsForThemeApplied: boolean;
  failsafe: NodeJS.Timeout;
}

/**
 * Port of the Swift hosts' `webView.alphaValue = 0` + `fadeInWebViewContent`: a drawn-in window shows fully transparent and fades in over 0.25 s ease-in once its page reports it has its theme, so the page's background never paints before the blueprint lines. Board pages report `basilBoardThemeApplied`; other pages are revealed once their init has been delivered.
 */
export class WindowRevealGate {
  private readonly pending = new Map<string, PendingReveal>();
  private readonly fades = new Map<string, NodeJS.Timeout>();

  /** Call before the window is first shown. */
  hideUntilReady(windowId: string, win: BrowserWindow, waitsForThemeApplied: boolean): void {
    if (this.pending.has(windowId) || win.isDestroyed()) return;
    win.setOpacity(0);
    const failsafe = setTimeout(() => this.reveal(windowId, 'failsafe'), REVEAL_FAILSAFE_MS);
    this.pending.set(windowId, { win, waitsForThemeApplied, failsafe });
  }

  /** The page's init was delivered, or a host-owned page posted its first message. */
  rendererReady(windowId: string): void {
    const entry = this.pending.get(windowId);
    if (entry && !entry.waitsForThemeApplied) this.reveal(windowId, 'renderer ready');
  }

  themeApplied(windowId: string): void {
    if (this.pending.has(windowId)) this.reveal(windowId, 'theme applied');
  }

  forget(windowId: string): void {
    const entry = this.pending.get(windowId);
    if (entry) clearTimeout(entry.failsafe);
    this.pending.delete(windowId);
    const fade = this.fades.get(windowId);
    if (fade) clearInterval(fade);
    this.fades.delete(windowId);
  }

  private reveal(windowId: string, trigger: string): void {
    const entry = this.pending.get(windowId);
    if (!entry) return;
    clearTimeout(entry.failsafe);
    this.pending.delete(windowId);
    const win = entry.win;
    traceWindow(windowId, 'fade-in started', `trigger=${trigger} ${describeWindow(win)}`);
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (win.isDestroyed()) {
        clearInterval(timer);
        this.fades.delete(windowId);
        return;
      }
      const progress = Math.min(1, (Date.now() - startedAt) / FADE_DURATION_MS);
      // CAMediaTimingFunction easeIn.
      win.setOpacity(progress * progress);
      if (progress >= 1) {
        clearInterval(timer);
        this.fades.delete(windowId);
        traceWindow(windowId, 'fade-in finished', describeWindow(win));
      }
    }, FADE_STEP_MS);
    this.fades.set(windowId, timer);
  }
}
