import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({}));

import type { WindowManager } from '../windows/windowManager';
import { LocalWebPreviewHost } from './localWebPreviewHost';
import { PreviewFolderRegistry } from './localWebPreviewProtocol';

class FakeContents extends EventEmitter {
  openHandler: (() => { action: string }) | null = null;
  setWindowOpenHandler(handler: () => { action: string }) {
    this.openHandler = handler;
  }
  capturePage = vi.fn(async () => ({ toPNG: () => Buffer.from('png-bytes') }));
  isDestroyed = () => false;
  executeJavaScript = vi.fn(async () => ['Renderer diagnostic at didFinish: {"readyState":"complete"}']);
}

function harness(sessionRoot: string | null = null) {
  const contents = new FakeContents();
  const browserWindow = { setTitle: vi.fn(), isDestroyed: () => false, webContents: contents };
  const closed: Array<(id: string) => void> = [];
  const loaded: Array<(id: string) => void> = [];
  const calls: Array<{ windowId: string; path: string; args: unknown[] }> = [];
  const windowManager = {
    openOrFocus: vi.fn(() => ({ windowId: 'localWebPreview:1', browserWindow })),
    getRecord: vi.fn(() => ({ windowId: 'localWebPreview:1', browserWindow })),
    onPresentationClosed: (listener: (id: string) => void) => closed.push(listener),
    onPageLoaded: (listener: (id: string) => void) => loaded.push(listener),
    callWindowGlobal: (windowId: string, globalPath: string, args: unknown[]) => calls.push({ windowId, path: globalPath, args }),
    applyVerb: vi.fn(),
    minimizeWindow: vi.fn(),
    setWindowPinned: vi.fn(),
  } as unknown as WindowManager;
  const api = { postJson: vi.fn(async () => ({})) };
  const folders = new PreviewFolderRegistry();
  const openExternal = vi.fn();
  const presentValidationAlert = vi.fn();
  const screenshots = mkdtempSync(path.join(os.tmpdir(), 'basil-preview-shots-'));
  const host = new LocalWebPreviewHost({
    windowManager,
    api: api as never,
    folders,
    getPort: () => 8123,
    getTheme: () => ({ primary: '#000' }),
    getFonts: () => ({ fontFamily: 'Helvetica-Light' }),
    openExternal,
    screenshotsDirectory: () => screenshots,
    validationSessionRoot: () => sessionRoot,
    presentValidationAlert,
  });
  return { host, contents, browserWindow, closed, loaded, calls, windowManager, api, folders, openExternal, presentValidationAlert };
}

function validationSession(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'basil-preview-session-'));
  const project = path.join(root, 'fixtures', 'documents', 'local-preview');
  mkdirSync(project, { recursive: true });
  writeFileSync(path.join(root, 'fixtures', 'documents', 'report.html'), '<p>report</p>');
  writeFileSync(path.join(project, 'index.html'), '<p>index</p>');
  writeFileSync(path.join(project, 'server.py'), 'print("serve")');
  return root;
}

const evidenceIn = (root: string) => JSON.parse(readFileSync(path.join(root, 'local-web-preview-evidence.json'), 'utf8'));

describe('LocalWebPreviewHost', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens a titled static preview and retries its init until acknowledged', () => {
    const h = harness();
    h.host.open({ mode: 'static', targetUrl: 'file:///tmp/site/index.html', artifactId: 'a', agentTaskId: 't', displayName: 'Site' });
    expect(h.browserWindow.setTitle).toHaveBeenCalledWith('Site');
    h.loaded.forEach((listener) => listener('localWebPreview:1'));
    vi.advanceTimersByTime(600);
    const inits = h.calls.filter((call) => call.path === 'window.basilLocalWebPreview.onInit');
    expect(inits).toHaveLength(3);
    const config = inits[0]!.args[0] as Record<string, unknown>;
    const previewUrl = String(config.previewContentUrl);
    expect(previewUrl).toMatch(/^basil-preview-file:\/\/[0-9a-f]{32}\/index\.html$/);
    expect(h.folders.folderFor(new URL(previewUrl).hostname)).toBe('/tmp/site');
    h.host.handleMessage('localWebPreview:1', { type: 'initAck' });
    vi.advanceTimersByTime(1000);
    expect(h.calls.filter((call) => call.path === 'window.basilLocalWebPreview.onInit')).toHaveLength(3);
    h.closed.forEach((listener) => listener('localWebPreview:1'));
    expect(h.folders.folderFor(new URL(previewUrl).hostname)).toBeUndefined();
  });

  it('sends appearance only after the ack', () => {
    const h = harness();
    h.host.open({ mode: 'devServer', targetUrl: 'http://127.0.0.1:5173/', artifactId: 'a', agentTaskId: 't' });
    h.host.refreshAppearance();
    expect(h.calls.some((call) => call.path.endsWith('onThemeChanged'))).toBe(false);
    h.host.handleMessage('localWebPreview:1', { type: 'initAck' });
    h.host.refreshAppearance();
    expect(h.calls.find((call) => call.path.endsWith('onThemeChanged'))?.args).toEqual([{ primary: '#000' }, { fontFamily: 'Helvetica-Light' }]);
  });

  it('blocks iframe navigation outside the mode and denies new windows', () => {
    const h = harness();
    h.host.open({ mode: 'devServer', targetUrl: 'http://127.0.0.1:5173/', artifactId: 'a', agentTaskId: 't' });
    const navigate = (url: string, isMainFrame = false) => {
      const event = { url, isMainFrame, preventDefault: vi.fn() };
      h.contents.emit('will-frame-navigate', event);
      return event.preventDefault.mock.calls.length > 0;
    };
    expect(navigate('http://127.0.0.1:5173/page')).toBe(false);
    expect(navigate('about:srcdoc')).toBe(false);
    expect(navigate('https://example.com/')).toBe(true);
    expect(navigate('basil-preview-file://x/a.html')).toBe(true);
    expect(navigate('https://example.com/', true)).toBe(false);
    expect(h.contents.openHandler?.()).toEqual({ action: 'deny' });
  });

  it('collects console evidence and load failures for the page', () => {
    const h = harness();
    h.host.open({ mode: 'devServer', targetUrl: 'http://127.0.0.1:5173/', artifactId: 'a', agentTaskId: 't' });
    h.contents.emit('console-message', { level: 'warning', message: 'slow' });
    h.contents.emit('console-message', { level: 'info', message: 'ready' });
    h.contents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:5173/', false);
    h.contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'http://127.0.0.1:5173/', false);
    h.host.handleMessage('localWebPreview:1', { type: 'getConsoleEvidence' });
    const evidence = h.calls.find((call) => call.path.endsWith('onConsoleEvidence'))?.args[0] as { text: string };
    expect(evidence.text).toBe(
      '[WARN] slow\n[LOG] ready\n[NATIVE] Provisional navigation failed for http://127.0.0.1:5173/: ERR_CONNECTION_REFUSED\n',
    );
  });

  it('handles window chrome intents and only safe external links', () => {
    const h = harness();
    h.host.open({ mode: 'static', targetUrl: 'file:///tmp/a.html', artifactId: 'a', agentTaskId: 't' });
    h.host.handleMessage('localWebPreview:1', { type: 'minimizeWidget' });
    h.host.handleMessage('localWebPreview:1', { type: 'setWindowPinned', pinned: true });
    h.host.handleMessage('localWebPreview:1', { type: 'openExternalUrl', url: 'https://example.com' });
    h.host.handleMessage('localWebPreview:1', { type: 'openExternalUrl', url: 'file:///etc/passwd' });
    h.host.handleMessage('localWebPreview:1', { type: 'closeWidget' });
    expect(h.windowManager.minimizeWindow).toHaveBeenCalledWith('localWebPreview:1');
    expect(h.windowManager.setWindowPinned).toHaveBeenCalledWith('localWebPreview:1', true);
    expect(h.openExternal.mock.calls).toEqual([['https://example.com']]);
    expect(h.windowManager.applyVerb).toHaveBeenCalledWith('localWebPreview:1', 'close');
  });

  it('stops the active dev-server session once when the window closes', () => {
    const h = harness();
    h.host.open({ mode: 'devServer', targetUrl: 'http://127.0.0.1:5173/', artifactId: 'art', agentTaskId: 'task', sessionId: 'old' });
    h.host.handleMessage('localWebPreview:1', { type: 'previewServerSessionStarted', sessionId: 'live' });
    h.host.handleMessage('localWebPreview:1', { type: 'previewWindowWillClose' });
    h.closed.forEach((listener) => listener('localWebPreview:1'));
    expect(h.api.postJson.mock.calls).toEqual([['/api/v1/agent-tasks/task/artifacts/art/local-preview/sessions/live/stop', {}]]);
  });

  it('does not stop static previews', () => {
    const h = harness();
    h.host.open({ mode: 'static', targetUrl: 'file:///tmp/a.html', artifactId: 'a', agentTaskId: 't', sessionId: 's' });
    h.closed.forEach((listener) => listener('localWebPreview:1'));
    expect(h.api.postJson).not.toHaveBeenCalled();
  });

  it('saves a screenshot and reports its path', async () => {
    vi.useRealTimers();
    const h = harness();
    h.host.open({ mode: 'static', targetUrl: 'file:///tmp/a.html', artifactId: 'a', agentTaskId: 't' });
    h.host.handleMessage('localWebPreview:1', { type: 'captureScreenshot' });
    await vi.waitFor(() => expect(h.calls.some((call) => call.path.endsWith('onScreenshotCaptured'))).toBe(true));
    const payload = h.calls.find((call) => call.path.endsWith('onScreenshotCaptured'))!.args[0] as { path: string };
    expect(payload.path).toMatch(/[0-9A-F-]{36}\.png$/);
    expect(readFileSync(payload.path, 'utf8')).toBe('png-bytes');
  });
});

describe('LocalWebPreviewHost validation hooks', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('does nothing outside a validation session', () => {
    const h = harness();
    h.host.submitValidationHTMLFeedback();
    h.host.openValidationLocalServerFixture();
    expect(h.presentValidationAlert.mock.calls).toEqual([['The validation session is unavailable.'], ['The validation session is unavailable.']]);
    h.host.open({ mode: 'static', targetUrl: 'file:///tmp/a.html', artifactId: 'a', agentTaskId: 't' });
    h.contents.emit('console-message', { level: 'info', message: 'ready' });
    h.loaded.forEach((listener) => listener('localWebPreview:1'));
    h.host.closeMostRecentValidationWindow();
    expect(h.contents.executeJavaScript).not.toHaveBeenCalled();
    expect(h.windowManager.applyVerb).not.toHaveBeenCalled();
  });

  it('queues the server start until the page acknowledges init', () => {
    const root = validationSession();
    const h = harness(root);
    h.host.openValidationLocalServerFixture();
    expect(h.calls.some((call) => call.path.endsWith('onValidationStartServer'))).toBe(false);
    h.host.handleMessage('localWebPreview:1', { type: 'initAck' });
    vi.runOnlyPendingTimers();
    const start = h.calls.find((call) => call.path.endsWith('onValidationStartServer'));
    expect(start?.args).toEqual([{ command: 'python3', args: ['server.py', '--host', '127.0.0.1', '--port', '43123'], cwd: path.join(root, 'fixtures', 'documents', 'local-preview'), port: 43123 }]);
    h.host.submitValidationLocalServerFeedback();
    expect(h.calls.filter((call) => call.path.endsWith('onValidationFeedback')).map((call) => call.args)).toEqual([
      [{ text: 'Validate the current server-preview lifecycle state and retain the automatic screenshot as reference.' }],
    ]);
  });

  it('reports a missing dev-server window for server feedback', () => {
    const h = harness(validationSession());
    h.host.submitValidationLocalServerFeedback();
    expect(h.presentValidationAlert).toHaveBeenCalledWith('No local-server preview window is open.');
  });

  it('opens a static fixture window for HTML feedback and sends it after init', () => {
    const h = harness(validationSession());
    h.host.submitValidationHTMLFeedback();
    expect(h.browserWindow.setTitle).toHaveBeenCalledWith('report.html');
    h.host.handleMessage('localWebPreview:1', { type: 'initAck' });
    vi.runOnlyPendingTimers();
    expect(h.calls.find((call) => call.path.endsWith('onValidationFeedback'))?.args).toEqual([
      { text: 'Validate the current rendered HTML state and retain the automatic screenshot as reference.' },
    ]);
  });

  it('persists console, session, and denial evidence for the window', () => {
    const root = validationSession();
    const h = harness(root);
    h.host.openValidationLocalServerFixture();
    expect(existsSync(path.join(root, 'local-web-preview-evidence.json'))).toBe(false);
    h.contents.emit('console-message', { level: 'error', message: 'boom' });
    h.host.handleMessage('localWebPreview:1', { type: 'previewServerSessionDenied', sessionId: 's1', lastError: 'port busy' });
    expect(evidenceIn(root)['validation-local-preview']).toMatchObject({ artifactID: 'validation-index', consoleEvidence: '[ERROR] boom\n', sessionID: 's1', deniedReason: 'port busy' });
    h.host.handleMessage('localWebPreview:1', { type: 'previewServerSessionStarted', sessionId: 's2' });
    const entry = evidenceIn(root)['validation-local-preview'];
    expect(entry.sessionID).toBe('s2');
    expect(entry.deniedReason).toBeUndefined();
  });

  it('records renderer diagnostics when the page loads', async () => {
    const root = validationSession();
    const h = harness(root);
    h.host.openValidationStaticFixture();
    h.loaded.forEach((listener) => listener('localWebPreview:1'));
    await vi.waitFor(() => expect(evidenceIn(root)['validation-html-live']?.consoleEvidence).toBe('[NATIVE] Renderer diagnostic at didFinish: {"readyState":"complete"}\n'));
  });

  it('closes the most recent preview window', () => {
    const h = harness(validationSession());
    h.host.openValidationStaticFixture();
    h.host.closeMostRecentValidationWindow();
    expect(h.windowManager.applyVerb).toHaveBeenCalledWith('localWebPreview:1', 'close');
  });
});
