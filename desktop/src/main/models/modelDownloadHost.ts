import { screen } from 'electron';
import type { WindowManager } from '../windows/windowManager';

/** One `/models/download/active` entry (`ModelDownloadActivityEntry`). */
export interface ModelDownloadActivityEntry {
  modelId: string;
  modelType: string;
  variant: string;
  progress: number;
  status: string;
  totalDownloaded: number;
  totalSize: number;
  message: string;
  currentFile: string;
  currentFilePercent: number;
  filesCompleted: number;
  totalFiles: number;
}

export interface ModelDownloadPanelSnapshot {
  phaseMessage: string;
  isComplete: boolean;
  quantizedPercentage: number;
  appIconDataUrl?: string | null;
  models: Array<{ modelId: string; status: string; progress: number; totalDownloaded: number | null; totalSize: number | null; isRetrying: boolean; message: string | null }>;
}

const ACTIVE_STATUSES = new Set(['queued', 'downloading']);
const READY_STATUSES = new Set(['completed', 'skipped_installed']);
/** Poll quickly only while a download is visible; the backend wakes the monitor when a new one is enqueued. */
const ACTIVE_POLL_MS = 2_000;
/** Safety net for downloads the wake event could not announce, such as a missed WebSocket message. */
const IDLE_POLL_MS = 30_000;
const UNAVAILABLE_POLL_MS = 5_000;
const TERMINAL_GRACE_MS = 4_000;
const WINDOW_ID = 'modelDownloads';
const PROTOCOL_VERSION = 1;
/** `ModelDownloadMiniPanelWebView.validWidthRange` and `validHeightRange`. */
const VALID_WIDTH = [240, 300] as const;
const VALID_HEIGHT = [140, 420] as const;
/** `WebKitWindowChromeAppearance.frameInset`. */
const CHROME_INSET = 4;
const SCREEN_PADDING = 16;
const FADE_OUT_MS = 300;

/** `ModelDownloadWindowController.snapshot(from:)`. */
export function modelDownloadSnapshot(entries: ModelDownloadActivityEntry[], appIconDataUrl: string | null): ModelDownloadPanelSnapshot {
  const modelCount = Math.max(entries.length, 1);
  const readyCount = entries.filter((entry) => READY_STATUSES.has(entry.status)).length;
  const isComplete = entries.length > 0 && readyCount === entries.length;
  const hasFailed = entries.some((entry) => entry.status === 'failed' || entry.status === 'user_canceled');
  return {
    phaseMessage: isComplete ? 'Model setup complete' : hasFailed ? 'Download needs attention' : 'Downloading models…',
    isComplete,
    quantizedPercentage: Math.trunc((readyCount / modelCount) * 100),
    appIconDataUrl,
    models: entries.map((entry) => {
      const message = (entry.message ?? '').trim();
      return {
        modelId: entry.modelId,
        status: entry.status,
        progress: entry.progress * 100,
        totalDownloaded: entry.totalDownloaded,
        totalSize: entry.totalSize,
        isRetrying: false,
        message: ACTIVE_STATUSES.has(entry.status) && message !== '' ? message : null,
      };
    }),
  };
}

/** `ModelDownloadWindowController.parseModelId`: the model type is everything before the first hyphen. */
export function parseModelId(modelId: string): { modelType: string; variant: string } | null {
  const index = modelId.indexOf('-');
  if (index < 0) return null;
  return { modelType: modelId.slice(0, index), variant: modelId.slice(index + 1) };
}

/** `GlobalModelDownloadMonitor` terminal-row grace: a finished row stays visible for four seconds after it was first seen finished. */
export class ModelDownloadEntryFilter {
  private readonly terminalObservedAt = new Map<string, number>();

  displayed(entries: ModelDownloadActivityEntry[], now: number): ModelDownloadActivityEntry[] {
    const shown: ModelDownloadActivityEntry[] = [];
    const fetched = new Set(entries.map((entry) => entry.modelId));
    for (const entry of entries) {
      if (ACTIVE_STATUSES.has(entry.status)) {
        this.terminalObservedAt.delete(entry.modelId);
        shown.push(entry);
        continue;
      }
      const observedAt = this.terminalObservedAt.get(entry.modelId) ?? now;
      this.terminalObservedAt.set(entry.modelId, observedAt);
      if (now - observedAt < TERMINAL_GRACE_MS) shown.push(entry);
    }
    for (const modelId of [...this.terminalObservedAt.keys()]) {
      if (!fetched.has(modelId)) this.terminalObservedAt.delete(modelId);
    }
    return shown;
  }
}

export interface ModelDownloadHostDeps {
  windowManager: WindowManager;
  getJson: <T>(routePath: string) => Promise<T>;
  postJson: (routePath: string, body: unknown) => Promise<unknown>;
  getTheme: () => unknown;
  getFonts: () => unknown;
  appIconDataUrl: () => string | null;
}

/** `GlobalModelDownloadMonitor` plus `ModelDownloadWindowController`: shows the floating download panel for any model download, whichever surface started it. */
export class ModelDownloadHost {
  private readonly filter = new ModelDownloadEntryFilter();
  private latestEntries: ModelDownloadActivityEntry[] = [];
  private hasLoadedContent = false;
  private started = false;
  private sleepTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeSleep: (() => void) | null = null;
  private wakeRequested = false;
  private dismissing = false;
  private iconDataUrl: string | null | undefined;

  constructor(private readonly deps: ModelDownloadHostDeps) {
    deps.windowManager.onPageLoaded((windowId) => {
      if (windowId === WINDOW_ID) this.sendInit();
    });
    deps.windowManager.onPresentationClosed((windowId) => {
      if (windowId !== WINDOW_ID) return;
      this.latestEntries = [];
      this.hasLoadedContent = false;
      this.dismissing = false;
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    void this.loop();
  }

  /** Ends the current wait so the next poll runs immediately. Called when the backend announces a new download. */
  wake(): void {
    this.wakeRequested = true;
    this.wakeSleep?.();
  }

  refreshAppearance(): void {
    if (!this.isVisible()) return;
    this.deps.windowManager.callWindowGlobal(WINDOW_ID, 'window.basilModelDownloadPanel.onThemeChanged', [this.deps.getTheme(), this.deps.getFonts()]);
  }

  handleIntent(body: Record<string, unknown>): void {
    if (body.protocolVersion !== PROTOCOL_VERSION || typeof body.type !== 'string') return;
    switch (body.type) {
      case 'rendererReady':
        return;
      case 'dismiss':
        this.dismiss();
        return;
      case 'retryModel':
      case 'cancelModel': {
        const modelId = typeof body.modelId === 'string' ? body.modelId : '';
        if (modelId === '' || !this.latestEntries.some((entry) => entry.modelId === modelId)) return;
        const parsed = parseModelId(modelId);
        if (!parsed) return;
        if (body.type === 'retryModel') {
          void this.deps.postJson('/models/download', { request: { model_type: parsed.modelType, variant: parsed.variant } }).catch(() => {});
        } else {
          void this.deps.postJson('/models/cancel', { model_type: parsed.modelType, variant: parsed.variant }).catch(() => {});
        }
        return;
      }
      case 'requestResize': {
        const width = typeof body.width === 'number' ? body.width : NaN;
        const height = typeof body.height === 'number' ? body.height : NaN;
        if (!Number.isFinite(width) || !Number.isFinite(height)) return;
        if (width < VALID_WIDTH[0] || width > VALID_WIDTH[1] || height < VALID_HEIGHT[0] || height > VALID_HEIGHT[1]) return;
        this.resize(width, height);
        return;
      }
      default:
        return;
    }
  }

  private async loop(): Promise<void> {
    for (;;) {
      const outcome = await this.poll();
      await this.sleepUntilNextPoll(outcome);
    }
  }

  private sleepUntilNextPoll(outcome: 'active' | 'idle' | 'unavailable'): Promise<void> {
    if (this.wakeRequested) {
      this.wakeRequested = false;
      return Promise.resolve();
    }
    const ms = outcome === 'active' ? ACTIVE_POLL_MS : outcome === 'idle' ? IDLE_POLL_MS : UNAVAILABLE_POLL_MS;
    return new Promise((resolve) => {
      const finish = () => {
        if (this.sleepTimer) clearTimeout(this.sleepTimer);
        this.sleepTimer = null;
        this.wakeSleep = null;
        this.wakeRequested = false;
        resolve();
      };
      this.wakeSleep = finish;
      this.sleepTimer = setTimeout(finish, ms);
    });
  }

  private async poll(): Promise<'active' | 'idle' | 'unavailable'> {
    let downloads: ModelDownloadActivityEntry[];
    try {
      const response = await this.deps.getJson<{ downloads?: Array<Record<string, unknown>> }>('/models/download/active');
      if (!Array.isArray(response?.downloads)) return 'unavailable';
      downloads = response.downloads.map(decodeEntry).filter((entry): entry is ModelDownloadActivityEntry => entry !== null);
    } catch {
      return 'unavailable';
    }
    const shown = this.filter.displayed(downloads, Date.now());
    if (shown.length === 0) {
      if (this.isVisible()) this.dismiss();
      return 'idle';
    }
    this.show();
    this.apply(shown);
    return 'active';
  }

  private isVisible(): boolean {
    const win = this.deps.windowManager.getRecord(WINDOW_ID)?.browserWindow;
    return Boolean(win && !win.isDestroyed() && win.isVisible());
  }

  private show(): void {
    const existing = this.deps.windowManager.getRecord(WINDOW_ID);
    if (existing && !existing.browserWindow.isDestroyed()) {
      if (this.dismissing) {
        this.dismissing = false;
        existing.browserWindow.setOpacity(1);
      }
      if (!existing.browserWindow.isVisible()) existing.browserWindow.showInactive();
      return;
    }
    this.hasLoadedContent = false;
    const record = this.deps.windowManager.openOrFocus(WINDOW_ID);
    const win = record.browserWindow;
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const area = display.workArea;
    const [width, height] = win.getSize();
    win.setPosition(Math.round(area.x + area.width - width - SCREEN_PADDING), Math.round(area.y + area.height - height - SCREEN_PADDING));
  }

  private apply(entries: ModelDownloadActivityEntry[]): void {
    this.latestEntries = entries;
    if (!this.hasLoadedContent) return;
    const snapshot = modelDownloadSnapshot(entries, null);
    delete snapshot.appIconDataUrl;
    this.deps.windowManager.callWindowGlobal(WINDOW_ID, 'window.basilModelDownloadPanel.onSnapshot', [snapshot]);
  }

  private sendInit(): void {
    if (this.iconDataUrl === undefined) this.iconDataUrl = this.deps.appIconDataUrl();
    this.hasLoadedContent = true;
    this.deps.windowManager.callWindowGlobal(WINDOW_ID, 'window.basilModelDownloadPanel.onInit', [
      { theme: this.deps.getTheme(), fonts: this.deps.getFonts(), snapshot: modelDownloadSnapshot(this.latestEntries, this.iconDataUrl) },
    ]);
  }

  /** Keeps the bottom-right corner fixed, as `resizePanel(to:)` keeps `maxX` and `minY`. */
  private resize(contentWidth: number, contentHeight: number): void {
    const win = this.deps.windowManager.getRecord(WINDOW_ID)?.browserWindow;
    if (!win || win.isDestroyed()) return;
    const width = Math.round(contentWidth + CHROME_INSET * 2);
    const height = Math.round(contentHeight + CHROME_INSET * 2);
    const current = win.getBounds();
    win.setMinimumSize(Math.min(width, current.width), Math.min(height, current.height));
    win.setBounds({ x: current.x + current.width - width, y: current.y + current.height - height, width, height }, false);
    win.setMinimumSize(width, height);
  }

  /** Fades out over 0.3 seconds and releases the window; the next poll shows a fresh one if a download is still running. */
  private dismiss(): void {
    const win = this.deps.windowManager.getRecord(WINDOW_ID)?.browserWindow;
    if (!win || win.isDestroyed() || this.dismissing) return;
    this.dismissing = true;
    const steps = 10;
    let step = 0;
    const timer = setInterval(() => {
      if (win.isDestroyed() || !this.dismissing) {
        clearInterval(timer);
        return;
      }
      step += 1;
      win.setOpacity(Math.max(0, 1 - step / steps));
      if (step >= steps) {
        clearInterval(timer);
        win.close();
      }
    }, FADE_OUT_MS / steps);
  }
}

function decodeEntry(raw: Record<string, unknown>): ModelDownloadActivityEntry | null {
  const str = (key: string) => (typeof raw[key] === 'string' ? (raw[key] as string) : null);
  const num = (key: string) => (typeof raw[key] === 'number' && Number.isFinite(raw[key]) ? (raw[key] as number) : null);
  const modelId = str('model_id') ?? str('modelId');
  const status = str('status');
  if (!modelId || !status) return null;
  return {
    modelId,
    modelType: str('model_type') ?? str('modelType') ?? '',
    variant: str('variant') ?? '',
    progress: num('progress') ?? 0,
    status,
    totalDownloaded: num('total_downloaded') ?? num('totalDownloaded') ?? 0,
    totalSize: num('total_size') ?? num('totalSize') ?? 0,
    message: str('message') ?? '',
    currentFile: str('current_file') ?? str('currentFile') ?? '',
    currentFilePercent: num('current_file_percent') ?? num('currentFilePercent') ?? 0,
    filesCompleted: num('files_completed') ?? num('filesCompleted') ?? 0,
    totalFiles: num('total_files') ?? num('totalFiles') ?? 0,
  };
}
