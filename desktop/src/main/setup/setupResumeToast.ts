import type { WindowManager } from '../windows/windowManager';

export const RESUME_TOAST_WINDOW_ID = 'setupResumeToast';
const PROTOCOL_VERSION = 1;
const TOAST_WIDTH = 320;
const FRAME_INSET = 4;
const MARGIN = 16;
const AUTO_DISMISS_MS = 20_000;
const WIDTH_RANGE = [280, 400] as const;
const HEIGHT_RANGE = [80, 320] as const;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** `positionPanel`: centered under the menu bar icon and kept on screen, or the top right of the screen without one. Electron frames are top-left based, so "below the icon" is a larger y. */
export function resumeToastFrame(contentHeight: number, anchor: Rect | null, workArea: Rect): Rect {
  const width = TOAST_WIDTH + FRAME_INSET * 2;
  const height = contentHeight + FRAME_INSET * 2;
  if (anchor && anchor.width > 0) {
    const x = Math.min(Math.max(anchor.x + anchor.width / 2 - width / 2, workArea.x + MARGIN), workArea.x + workArea.width - width - MARGIN);
    return { x: Math.round(x), y: Math.round(anchor.y + anchor.height + 8), width, height };
  }
  return { x: workArea.x + workArea.width - width - MARGIN, y: workArea.y + MARGIN, width, height };
}

export interface SetupResumeToastDeps {
  windowManager: WindowManager;
  appearance(): { theme: unknown; fonts: unknown };
  trayBounds(): Rect | null;
  workAreaNear(anchor: Rect | null): Rect;
  onResume(): void;
  dismissReminder(): Promise<void>;
}

/** Port of `SetupAssistantResumeToastWindowController`: a non-activating card that stays invisible until the page reports its height, and dismisses itself after 20 seconds as "Remind me later". */
export class SetupResumeToast {
  private shownThisLaunch = false;
  private presented = false;
  private revealed = false;
  private autoDismiss: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: SetupResumeToastDeps) {}

  /** The once-per-launch flag is consumed only when the toast is actually presented. */
  presentIfPending(state: { pendingSetupAssistant: boolean; reminderDismissed: boolean }): void {
    if (this.shownThisLaunch || this.presented) return;
    if (!state.pendingSetupAssistant || state.reminderDismissed) return;
    this.shownThisLaunch = true;
    this.presented = true;
    this.revealed = false;
    const record = this.deps.windowManager.openOrFocus(RESUME_TOAST_WINDOW_ID);
    record.browserWindow.setOpacity(0);
    record.browserWindow.once('closed', () => this.cleanup());
    this.autoDismiss = setTimeout(() => this.dismiss(), AUTO_DISMISS_MS);
  }

  handleMessage(body: Record<string, unknown>): void {
    const type = typeof body.type === 'string' ? body.type : null;
    if (!type) return;
    if (body.protocolVersion !== PROTOCOL_VERSION) {
      // eslint-disable-next-line no-console
      console.warn(`[SetupAssistantResumeToast] Rejected "${type}" with protocolVersion ${String(body.protocolVersion)}`);
      return;
    }
    switch (type) {
      case 'rendererReady': {
        const { theme, fonts } = this.deps.appearance();
        this.deps.windowManager.callWindowGlobal(RESUME_TOAST_WINDOW_ID, 'window.basilSetupAssistantResumeToast.onInit', [{ theme, fonts }]);
        return;
      }
      case 'resume':
        this.dismiss();
        this.deps.onResume();
        return;
      case 'remindLater':
        // No backend write: the pending flag is still set, so the toast returns next launch.
        this.dismiss();
        return;
      case 'dontRemind':
        this.dismiss();
        void this.deps.dismissReminder();
        return;
      case 'requestResize': {
        const width = Number(body.width);
        const height = Number(body.height);
        if (!Number.isFinite(width) || !Number.isFinite(height) || width < WIDTH_RANGE[0] || width > WIDTH_RANGE[1] || height < HEIGHT_RANGE[0] || height > HEIGHT_RANGE[1]) return;
        this.reveal(height);
        return;
      }
      default:
        // eslint-disable-next-line no-console
        console.warn(`[SetupAssistantResumeToast] Unknown message type "${type}"`);
    }
  }

  refreshAppearance(): void {
    if (!this.presented) return;
    const { theme, fonts } = this.deps.appearance();
    this.deps.windowManager.callWindowGlobal(RESUME_TOAST_WINDOW_ID, 'window.basilSetupAssistantResumeToast.onThemeChanged', [theme, fonts]);
  }

  dismiss(): void {
    if (this.autoDismiss) clearTimeout(this.autoDismiss);
    this.autoDismiss = null;
    const win = this.deps.windowManager.browserWindowFor(RESUME_TOAST_WINDOW_ID);
    this.presented = false;
    if (!win) return;
    const startedAt = Date.now();
    const fade = () => {
      if (win.isDestroyed()) return;
      const progress = Math.min(1, (Date.now() - startedAt) / 180);
      win.setOpacity(1 - progress);
      if (progress < 1) setTimeout(fade, 16);
      else win.close();
    };
    fade();
  }

  /** `showAtMeasuredSize`: only the first measured height places and reveals the card. */
  private reveal(contentHeight: number): void {
    const win = this.deps.windowManager.browserWindowFor(RESUME_TOAST_WINDOW_ID);
    if (!win || this.revealed || !this.presented) return;
    this.revealed = true;
    const anchor = this.deps.trayBounds();
    win.setBounds(resumeToastFrame(contentHeight, anchor, this.deps.workAreaNear(anchor)));
    win.showInactive();
    const startedAt = Date.now();
    const fade = () => {
      if (win.isDestroyed()) return;
      const progress = Math.min(1, (Date.now() - startedAt) / 200);
      win.setOpacity(progress);
      if (progress < 1) setTimeout(fade, 16);
    };
    fade();
  }

  private cleanup(): void {
    if (this.autoDismiss) clearTimeout(this.autoDismiss);
    this.autoDismiss = null;
    this.presented = false;
  }
}
