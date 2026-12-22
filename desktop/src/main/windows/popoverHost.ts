import { BrowserWindow, screen } from 'electron';
import { attachWindowTrace } from './windowTrace';

export interface TransientPopoverAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TransientPopoverPayload {
  kind: 'modelPicker' | 'transcriptionError';
  data: Record<string, unknown>;
  /** Content size; the model pickers size to their model count. */
  size?: { width: number; height: number };
  /** The macOS popovers open on the anchor's top edge (`preferredEdge: .minY` on a flipped web view). */
  preferredEdge?: 'above' | 'below';
  /** Window fill painted before the page loads, so the popover is never see-through. */
  backgroundColor?: string;
}

/**
 * Host-managed frameless transient popover BrowserWindow replacing legacy NSPopover
 * for the 3 small-window model pickers and Transcription error popover (Phase 1C Islands 3 & 4).
 * Routes user selections and dismissals back to the opener window cleanly.
 */
export class TransientPopoverHost {
  private popoverWindow: BrowserWindow | null = null;
  private activeResultHandler: ((result: Record<string, unknown>) => void) | null = null;
  private settled = false;

  constructor(
    private readonly preloadPath: string,
    private readonly onPopoverWebContentsCreated?: (webContentsId: number) => () => void,
  ) {}

  open(
    anchor: TransientPopoverAnchor,
    payload: TransientPopoverPayload,
    onResult: (result: Record<string, unknown>) => void,
  ): void {
    this.close();
    this.settled = false;
    this.activeResultHandler = onResult;

    const width = payload.size?.width ?? 340;
    const height = payload.size?.height ?? 180;
    const display = screen.getDisplayNearestPoint({ x: anchor.x, y: anchor.y }).workArea;

    const centeredX = anchor.x + anchor.width / 2 - width / 2;
    const x = Math.max(display.x + 8, Math.min(centeredX, display.x + display.width - width - 8));
    const fitsAbove = anchor.y - height - 6 >= display.y;
    const fitsBelow = anchor.y + anchor.height + 6 + height <= display.y + display.height;
    const placeAbove = payload.preferredEdge === 'above' ? fitsAbove || !fitsBelow : !fitsBelow && fitsAbove;
    const y = placeAbove
      ? Math.max(display.y + 8, anchor.y - height - 6)
      : Math.min(anchor.y + anchor.height + 6, display.y + display.height - height - 8);

    const win = new BrowserWindow({
      x: Math.round(x),
      y: Math.round(y),
      width,
      height,
      show: false,
      frame: false,
      transparent: false,
      backgroundColor: payload.backgroundColor ?? '#ffffff',
      roundedCorners: true,
      hasShadow: true,
      resizable: false,
      movable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });

    this.popoverWindow = win;
    attachWindowTrace(`popover:${payload.kind}`, win);
    // Shown once the page has painted, so the compositor never presents a surface nothing has drawn into.
    win.once('ready-to-show', () => {
      if (!win.isDestroyed() && this.popoverWindow === win) win.show();
    });
    const unregisterBootstrap = this.onPopoverWebContentsCreated?.(win.webContents.id);
    win.on('blur', () => {
      this.commitResult({ action: 'dismiss', dismissed: true });
    });
    win.on('closed', () => {
      unregisterBootstrap?.();
      if (this.popoverWindow === win) {
        this.popoverWindow = null;
      }
      if (!this.settled) {
        this.commitResult({ action: 'dismiss', dismissed: true });
      }
    });

    const encoded = encodeURIComponent(JSON.stringify({ kind: payload.kind, ...payload.data }));
    void win.loadURL(
      `basil-app://app/AgentTaskWebAssets/src/entries/transient-popover.html?payload=${encoded}`,
    );
  }

  commitResult(result: Record<string, unknown>): void {
    if (this.settled) return;
    this.settled = true;
    const handler = this.activeResultHandler;
    this.activeResultHandler = null;
    handler?.(result);
    this.close();
  }

  close(): void {
    if (this.popoverWindow && !this.popoverWindow.isDestroyed()) {
      this.popoverWindow.close();
    }
    this.popoverWindow = null;
  }
}
