import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;

interface FakeWindow {
  webContents: { executeJavaScript: ReturnType<typeof vi.fn> };
  emitWebContents: (event: string, ...args: unknown[]) => void;
}

const created: FakeWindow[] = [];

vi.mock('electron', () => {
  class FakeBrowserWindow {
    static getFocusedWindow() {
      return null;
    }

    constructor() {
      const webContentsHandlers = new Map<string, Handler[]>();
      const addHandler = (event: string, handler: Handler) => {
        webContentsHandlers.set(event, [...(webContentsHandlers.get(event) ?? []), handler]);
      };
      const webContents = {
        id: created.length + 100,
        on: vi.fn(addHandler),
        once: vi.fn(addHandler),
        executeJavaScript: vi.fn(() => Promise.resolve()),
        insertCSS: vi.fn(),
        send: vi.fn(),
        isDestroyed: () => false,
      };
      const target: Record<string, unknown> = {
        webContents,
        on: vi.fn(),
        once: vi.fn(),
        loadURL: vi.fn(() => Promise.resolve()),
        isDestroyed: () => false,
        isVisible: () => false,
        getBounds: () => ({ x: 0, y: 0, width: 900, height: 700 }),
        emitWebContents: (event: string, ...args: unknown[]) => {
          for (const handler of webContentsHandlers.get(event) ?? []) handler(...args);
        },
      };
      const proxy = new Proxy(target, {
        get: (object, property: string) => (property in object ? object[property] : vi.fn()),
      });
      created.push(proxy as unknown as FakeWindow);
      return proxy;
    }
  }
  return {
    BrowserWindow: FakeBrowserWindow,
    WebContentsView: class {},
    screen: {
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 1000 } }),
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 1000 } }),
    },
  };
});

import { WindowManager } from './windowManager';

function manager(): WindowManager {
  return new WindowManager({
    preloadPath: '/tmp/preload.js',
    getWebviewToken: () => null,
    getBackendPort: () => '8000',
    getTextScale: () => 1,
    getDateDisplay: () => ({}),
  });
}

function navigationCalls(window: FakeWindow): string[] {
  return window.webContents.executeJavaScript.mock.calls
    .map((call) => String(call[0]))
    .filter((script) => script.includes('basilSettingsShell'));
}

beforeEach(() => {
  created.length = 0;
});

describe('opening Settings on a specific tab', () => {
  it('opens a new Settings window on the requested tab and sub-tab once its page has loaded', () => {
    manager().openOrFocus('settings', { tab: 'transcription', subTab: 'history' });
    const window = created[0];
    expect(navigationCalls(window)).toHaveLength(0);

    window.emitWebContents('did-finish-load');

    const calls = navigationCalls(window);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('"tabId":"transcription"');
    expect(calls[0]).toContain('"subTabId":"history"');
  });

  it('leaves a new Settings window on its default tab when no tab was requested', () => {
    manager().openOrFocus('settings');
    created[0].emitWebContents('did-finish-load');
    expect(navigationCalls(created[0])).toHaveLength(0);
  });

  it('applies the latest request when a second one arrives while the window is still loading', () => {
    const windows = manager();
    windows.openOrFocus('settings', { tab: 'models' });
    windows.openOrFocus('settings', { tab: 'transcription', subTab: 'history' });
    expect(created).toHaveLength(1);

    created[0].emitWebContents('did-finish-load');

    const calls = navigationCalls(created[0]).filter((script) => script.includes('"tabId":"transcription"'));
    expect(calls.length).toBeGreaterThan(0);
    expect(navigationCalls(created[0]).at(-1)).toContain('"subTabId":"history"');
  });

  it('navigates an already loaded Settings window immediately', () => {
    const windows = manager();
    windows.openOrFocus('settings');
    created[0].emitWebContents('did-finish-load');
    expect(navigationCalls(created[0])).toHaveLength(0);

    windows.openOrFocus('settings', { tab: 'transcription', subTab: 'history' });

    const calls = navigationCalls(created[0]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('"subTabId":"history"');
  });

  it('does not navigate again when the Settings page reloads', () => {
    manager().openOrFocus('settings', { tab: 'transcription', subTab: 'history' });
    created[0].emitWebContents('did-finish-load');
    created[0].emitWebContents('did-finish-load');
    expect(navigationCalls(created[0])).toHaveLength(1);
  });
});
