import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { WebContents } from 'electron';
import type { BackendApiClient } from '../backend/backendApiClient';
import { isAllowedExternalUrl } from '../bridge/bridgeRouter';
import type { WindowManager } from '../windows/windowManager';
import {
  allowsLocalPreviewNavigation,
  ConsoleEvidence,
  consoleEvidenceLevel,
  isInlineFrameDocument,
  type LocalWebPreviewRequest,
  previewFileUrl,
  previewInitConfig,
  previewScreenshotsDirectory,
  previewWindowTitle,
  staticPreviewSource,
  stopSessionRoute,
} from './localWebPreviewLogic';
import type { PreviewFolderRegistry } from './localWebPreviewProtocol';
import {
  rendererDiagnosticScript,
  VALIDATION_HTML_FEEDBACK,
  VALIDATION_SERVER_FEEDBACK,
  validationLocalServerFixture,
  validationStaticFixture,
  writeValidationEvidence,
} from './localWebPreviewValidation';

const WINDOW_KIND = 'localWebPreview';
const PAGE_GLOBAL = 'window.basilLocalWebPreview';
const INIT_RETRY_INTERVAL_MS = 250;
const MAX_INIT_ATTEMPTS = 240;

export interface LocalWebPreviewHostDeps {
  windowManager: WindowManager;
  api: Pick<BackendApiClient, 'postJson'>;
  folders: PreviewFolderRegistry;
  getPort: () => number;
  getTheme: () => unknown;
  getFonts: () => unknown;
  openExternal: (url: string) => void;
  screenshotsDirectory?: () => string;
  /** The validation session's root, where the evidence file lives; null outside a validation session, which turns every validation hook off. */
  validationSessionRoot?: () => string | null;
  presentValidationAlert?: (message: string) => void;
}

interface PreviewWindow {
  request: LocalWebPreviewRequest;
  folderHost: string | null;
  previewContentUrl: string | null;
  activeSessionId: string | null;
  hasReceivedInitAck: boolean;
  initGeneration: number;
  stopRequested: boolean;
  evidence: ConsoleEvidence;
  lastDeniedError: string | null;
  lastScreenshotPath: string | null;
  pendingValidationActions: Array<() => void>;
}

/** Port of `AgentTaskLocalWebPreviewWindowController` and its per-window host. */
export class LocalWebPreviewHost {
  private readonly windows = new Map<string, PreviewWindow>();

  constructor(private readonly deps: LocalWebPreviewHostDeps) {
    deps.windowManager.onPresentationClosed((windowId) => this.windowClosed(windowId));
    deps.windowManager.onPageLoaded((windowId) => {
      if (!this.windows.has(windowId)) return;
      void this.recordRendererDiagnostics(windowId, 'didFinish');
      this.sendInitWithRetry(windowId);
    });
  }

  /** `open(...)`: every request opens its own window, titled for its artifact and showing its file or dev server. */
  open(request: LocalWebPreviewRequest): string {
    const record = this.deps.windowManager.openOrFocus(WINDOW_KIND);
    const windowId = record.windowId;
    const source = staticPreviewSource(request);
    const folderHost = source ? this.deps.folders.register(source.directory) : null;
    const previewContentUrl = source && folderHost ? previewFileUrl(folderHost, source.filename) : null;
    this.windows.set(windowId, {
      request,
      folderHost,
      previewContentUrl,
      activeSessionId: request.sessionId ?? null,
      hasReceivedInitAck: false,
      initGeneration: 0,
      stopRequested: false,
      evidence: new ConsoleEvidence(),
      lastDeniedError: null,
      lastScreenshotPath: null,
      pendingValidationActions: [],
    });
    record.browserWindow.setTitle(previewWindowTitle(request));
    this.watchContents(windowId, record.browserWindow.webContents);
    return windowId;
  }

  /** The Validation menu's "Open HTML Preview Fixture". */
  openValidationStaticFixture(): void {
    const fixture = validationStaticFixture(this.validationSessionRoot());
    if (typeof fixture !== 'string') this.open(fixture);
  }

  /** `submitValidationHTMLPreviewFeedback()`: a new static fixture window, which submits feedback once its page acknowledges init. */
  submitValidationHTMLFeedback(): void {
    const fixture = validationStaticFixture(this.validationSessionRoot());
    if (typeof fixture === 'string') return this.deps.presentValidationAlert?.(fixture);
    const windowId = this.open(fixture);
    this.queueValidationAction(windowId, () => this.call(windowId, 'onValidationFeedback', { text: VALIDATION_HTML_FEEDBACK }));
  }

  /** `openValidationLocalServerPreview()`: the dev-server fixture window, which starts the fixture's server once its page acknowledges init. */
  openValidationLocalServerFixture(): void {
    const fixture = validationLocalServerFixture(this.validationSessionRoot());
    if (typeof fixture === 'string') return this.deps.presentValidationAlert?.(fixture);
    const windowId = this.open(fixture.request);
    this.queueValidationAction(windowId, () => this.call(windowId, 'onValidationStartServer', fixture.server));
  }

  /** `submitValidationLocalServerPreviewFeedback()`: feedback against the most recently opened dev-server window. */
  submitValidationLocalServerFeedback(): void {
    const windowId = [...this.windows].reverse().find(([, entry]) => entry.request.mode === 'devServer')?.[0];
    if (!windowId) return this.deps.presentValidationAlert?.('No local-server preview window is open.');
    this.queueValidationAction(windowId, () => this.call(windowId, 'onValidationFeedback', { text: VALIDATION_SERVER_FEEDBACK }));
  }

  /** `closeMostRecentValidationPreviewWindow()`: the preview's only close control is inside its page, which accessibility tooling cannot reliably reach. */
  closeMostRecentValidationWindow(): void {
    if (!this.validationSessionRoot()) return;
    const windowId = [...this.windows.keys()].pop();
    if (windowId) this.deps.windowManager.applyVerb(windowId, 'close');
  }

  handleMessage(windowId: string, body: Record<string, unknown>): void {
    const entry = this.windows.get(windowId);
    if (!entry) return;
    switch (body.type) {
      case 'initAck': {
        entry.hasReceivedInitAck = true;
        const actions = entry.pendingValidationActions.splice(0);
        if (actions.length > 0) setImmediate(() => actions.forEach((action) => action()));
        break;
      }
      case 'rendererReady':
        this.sendInitWithRetry(windowId);
        break;
      case 'closeWidget':
        this.deps.windowManager.applyVerb(windowId, 'close');
        break;
      case 'minimizeWidget':
        this.deps.windowManager.minimizeWindow(windowId);
        break;
      case 'setWindowPinned':
        this.deps.windowManager.setWindowPinned(windowId, Boolean(body.pinned ?? body.isPinned));
        break;
      case 'openExternalUrl':
        if (typeof body.url === 'string' && isAllowedExternalUrl(body.url)) this.deps.openExternal(body.url);
        break;
      case 'captureScreenshot':
        entry.hasReceivedInitAck = true;
        void this.captureScreenshot(windowId);
        break;
      case 'getConsoleEvidence':
        entry.hasReceivedInitAck = true;
        this.call(windowId, 'onConsoleEvidence', { text: entry.evidence.text });
        break;
      case 'previewWindowWillClose':
        this.stopSessionOnClose(entry);
        break;
      case 'previewServerSessionStarted':
        entry.activeSessionId = typeof body.sessionId === 'string' ? body.sessionId : null;
        entry.lastDeniedError = null;
        this.persistValidationEvidence(windowId);
        break;
      case 'previewServerSessionDenied':
        entry.activeSessionId = typeof body.sessionId === 'string' ? body.sessionId : null;
        entry.lastDeniedError = typeof body.lastError === 'string' ? body.lastError : null;
        this.persistValidationEvidence(windowId);
        break;
      default:
        break;
    }
  }

  /** Before the page acknowledges its init, every init attempt already carries the current appearance. */
  refreshAppearance(): void {
    for (const [windowId, entry] of this.windows) {
      if (entry.hasReceivedInitAck) this.call(windowId, 'onThemeChanged', this.deps.getTheme(), this.deps.getFonts());
    }
  }

  private watchContents(windowId: string, contents: WebContents): void {
    // Preview content may navigate only inside its iframe; it must never open windows.
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-frame-navigate', (event) => {
      const entry = this.windows.get(windowId);
      if (!entry) return;
      if (event.isMainFrame) return;
      if (isInlineFrameDocument(event.url)) return;
      if (!allowsLocalPreviewNavigation(event.url, entry.request.mode)) event.preventDefault();
    });
    contents.on('console-message', (event) => {
      this.appendEvidence(windowId, consoleEvidenceLevel(event.level), event.message);
    });
    contents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
      if (errorCode === -3) return;
      const kind = isMainFrame ? 'Navigation failed' : 'Provisional navigation failed';
      this.appendEvidence(windowId, 'native', `${kind} for ${validatedUrl || '<unknown>'}: ${errorDescription}`);
    });
  }

  private appendEvidence(windowId: string, level: string, message: string): void {
    if (this.windows.get(windowId)?.evidence.append(level, message)) this.persistValidationEvidence(windowId);
  }

  private validationSessionRoot(): string | null {
    return this.deps.validationSessionRoot?.() ?? null;
  }

  /** `queueValidationAction`: a validation session only; it runs now when the page has acknowledged init, otherwise when it does. */
  private queueValidationAction(windowId: string, action: () => void): void {
    const entry = this.windows.get(windowId);
    if (!entry || !this.validationSessionRoot()) return;
    if (entry.hasReceivedInitAck) action();
    else entry.pendingValidationActions.push(action);
  }

  private persistValidationEvidence(windowId: string): void {
    const sessionRoot = this.validationSessionRoot();
    const entry = this.windows.get(windowId);
    if (!sessionRoot || !entry) return;
    writeValidationEvidence(sessionRoot, {
      agentTaskID: entry.request.agentTaskId,
      artifactID: entry.request.artifactId,
      consoleEvidence: entry.evidence.text,
      ...(entry.activeSessionId ? { sessionID: entry.activeSessionId } : {}),
      ...(entry.lastDeniedError ? { deniedReason: entry.lastDeniedError } : {}),
      ...(entry.lastScreenshotPath ? { screenshotPath: entry.lastScreenshotPath } : {}),
    });
  }

  private async recordRendererDiagnostics(windowId: string, stage: string): Promise<void> {
    if (!this.validationSessionRoot()) return;
    const contents = this.deps.windowManager.getRecord(windowId)?.browserWindow.webContents;
    if (!contents || contents.isDestroyed()) return;
    try {
      const lines: unknown = await contents.executeJavaScript(rendererDiagnosticScript(stage), true);
      for (const line of Array.isArray(lines) ? lines : []) if (typeof line === 'string') this.appendEvidence(windowId, 'native', line);
    } catch (error) {
      this.appendEvidence(windowId, 'native', `Renderer diagnostic at ${stage} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** `sendInitWithRetry`: the page may register its handler after the first call, so the init repeats every 250 ms until it is acknowledged. */
  private sendInitWithRetry(windowId: string): void {
    const entry = this.windows.get(windowId);
    if (!entry || entry.hasReceivedInitAck) return;
    const generation = ++entry.initGeneration;
    const attempt = (count: number) => {
      const current = this.windows.get(windowId);
      if (!current || current.initGeneration !== generation || current.hasReceivedInitAck || count >= MAX_INIT_ATTEMPTS) return;
      this.call(
        windowId,
        'onInit',
        previewInitConfig(current.request, current.previewContentUrl, this.deps.getPort(), this.deps.getTheme(), this.deps.getFonts()),
      );
      setTimeout(() => attempt(count + 1), INIT_RETRY_INTERVAL_MS);
    };
    attempt(0);
  }

  /** `captureScreenshot()`: the whole window's page as a PNG in the screenshots folder, or the error that stopped it. */
  private async captureScreenshot(windowId: string): Promise<void> {
    const record = this.deps.windowManager.getRecord(windowId);
    if (!record || record.browserWindow.isDestroyed()) return;
    try {
      const image = await record.browserWindow.webContents.capturePage();
      const png = image.toPNG();
      if (png.length === 0) throw new Error('Screenshot capture failed.');
      const directory = (this.deps.screenshotsDirectory ?? previewScreenshotsDirectory)();
      await mkdir(directory, { recursive: true });
      const filePath = path.join(directory, `${randomUUID().toUpperCase()}.png`);
      await writeFile(filePath, png);
      const entry = this.windows.get(windowId);
      if (entry) entry.lastScreenshotPath = filePath;
      this.persistValidationEvidence(windowId);
      this.call(windowId, 'onScreenshotCaptured', { path: filePath });
    } catch (error) {
      this.call(windowId, 'onScreenshotCaptured', { error: error instanceof Error ? error.message : 'Screenshot capture failed.' });
    }
  }

  /** `stopLocalPreviewSessionOnClose()`: a dev-server preview stops its backend session once, when the page or the window closes. */
  private stopSessionOnClose(entry: PreviewWindow): void {
    if (entry.request.mode !== 'devServer' || !entry.activeSessionId || entry.stopRequested) return;
    if (this.deps.getPort() <= 0) return;
    entry.stopRequested = true;
    const route = stopSessionRoute(entry.request.agentTaskId, entry.request.artifactId, entry.activeSessionId);
    void this.deps.api.postJson(route, {}).catch(() => undefined);
  }

  private windowClosed(windowId: string): void {
    const entry = this.windows.get(windowId);
    if (!entry) return;
    this.stopSessionOnClose(entry);
    if (entry.folderHost) this.deps.folders.release(entry.folderHost);
    this.windows.delete(windowId);
  }

  private call(windowId: string, method: string, ...args: unknown[]): void {
    this.deps.windowManager.callWindowGlobal(windowId, `${PAGE_GLOBAL}.${method}`, args);
  }
}
