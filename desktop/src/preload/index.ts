import { contextBridge, ipcRenderer, webUtils } from 'electron';

export interface WindowBootstrapConfig {
  windowId: string;
  windowKind: string;
  allowedHandlers: string[];
  blueprintReveal: boolean;
  textScale: number;
  dateDisplay: Record<string, unknown>;
  initialWebviewToken: string | null;
  initialBackendPort: string;
  documentDataset?: Record<string, string>;
  pageConfig?: { global: string; value: Record<string, unknown> } | null;
  initialRootStyle?: Record<string, string> | null;
}

const bootstrap = ipcRenderer.sendSync('basil:get-window-bootstrap') as WindowBootstrapConfig | null;

if (bootstrap) {
  // The preload runs before `<html>` is parsed, so the flags and the current theme colors go on as soon as the root element exists and before any page script runs; the page's own theme code replaces the colors when its init arrives.
  const dataset = Object.entries(bootstrap.documentDataset ?? {});
  const rootStyle = Object.entries(bootstrap.initialRootStyle ?? {});
  const applyRoot = (): boolean => {
    const root = document.documentElement;
    if (!root) return false;
    for (const [key, value] of dataset) root.dataset[key] = value;
    for (const [property, value] of rootStyle) root.style.setProperty(property, value);
    return true;
  };
  if ((dataset.length > 0 || rootStyle.length > 0) && !applyRoot()) {
    const observer = new MutationObserver(() => {
      if (applyRoot()) observer.disconnect();
    });
    observer.observe(document, { childList: true });
  }

  const messageHandlers: Record<string, { postMessage: (payload: unknown) => Promise<unknown> | void }> = {};

  for (const handlerName of bootstrap.allowedHandlers) {
    if (typeof handlerName !== 'string' || !handlerName) continue;
    messageHandlers[handlerName] = {
      postMessage(payload: unknown): void {
        ipcRenderer.send('basil:bridge-message', {
          windowId: bootstrap.windowId,
          handlerName,
          payload,
        });
      },
    };
  }

  messageHandlers['basilBackendCredentials'] = {
    postMessage(): Promise<{ token: string | null; port: string }> {
      return ipcRenderer.invoke('basil:backend-credentials');
    },
  };

  contextBridge.exposeInMainWorld('webkit', Object.freeze({ messageHandlers: Object.freeze(messageHandlers) }));
  contextBridge.exposeInMainWorld(
    'basilHost',
    Object.freeze({
      platform: process.platform,
      windowId: bootstrap.windowId,
      windowKind: bootstrap.windowKind,
      postMessage(handlerName: string, payload: unknown): void {
        const target = messageHandlers[handlerName];
        if (target) target.postMessage(payload);
      },
      onHostDispatch(listener: (event: { fn: string; args: unknown[] }) => void): () => void {
        const wrapped = (_event: Electron.IpcRendererEvent, data: { fn: string; args: unknown[] }) =>
          listener(data);
        ipcRenderer.on('basil:host-dispatch', wrapped);
        return () => ipcRenderer.removeListener('basil:host-dispatch', wrapped);
      },
    }),
  );

  contextBridge.exposeInMainWorld('basilBlueprintReveal', Boolean(bootstrap.blueprintReveal));
  contextBridge.exposeInMainWorld('__basilDateDisplay', Object.freeze(bootstrap.dateDisplay));
  contextBridge.exposeInMainWorld(
    'basilSettingsConfig',
    Object.freeze({
      apiBaseUrl: `http://127.0.0.1:${bootstrap.initialBackendPort || '8000'}`,
    }),
  );
  if (bootstrap.pageConfig && /^[A-Za-z_$][\w$]*$/.test(bootstrap.pageConfig.global)) {
    // A plain writable global, because the host replaces it when the appearance changes, as Swift's theme refresh does.
    contextBridge.executeInMainWorld({
      func: (name: string, value: Record<string, unknown>) => {
        (window as unknown as Record<string, unknown>)[name] = value;
      },
      args: [bootstrap.pageConfig.global, bootstrap.pageConfig.value],
    });
  }
  contextBridge.exposeInMainWorld(
    '__basilInitialBootstrap',
    Object.freeze({
      textScale: bootstrap.textScale,
      initialToken: bootstrap.initialWebviewToken,
      initialPort: bootstrap.initialBackendPort,
    }),
  );

  // `FirstClickWebView.performDragOperation`: a page never sees the absolute path of a dropped file, so the host reads it here and hands it to whatever the page attaches files to. The page's own `drop` handlers still run, which clears its "Drop files here" highlight; only Chromium's default of opening the file in the window is stopped.
  const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  window.addEventListener(
    'dragover',
    (event) => {
      if (carriesFiles(event)) event.preventDefault();
    },
    true,
  );
  window.addEventListener(
    'drop',
    (event) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      const paths = Array.from(event.dataTransfer?.files ?? [])
        .map((file) => webUtils.getPathForFile(file))
        .filter((filePath) => filePath.length > 0);
      if (paths.length > 0) ipcRenderer.send('basil:files-dropped', { paths });
    },
    true,
  );

  // WebKit on macOS never focuses a button, link, or toggle that is clicked; Chromium does, and then Space and Return re-press whatever was clicked last and it draws a focus ring. A control that takes focus from the click it is under gives it up again, so the click still lands, the previously focused field still blurs, and keyboard and programmatic focus are untouched.
  const clickWithoutFocusSelector =
    'button, summary, a[href], [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="menuitem"], input[type="checkbox"], input[type="radio"], input[type="button"], input[type="submit"], input[type="reset"], input[type="range"], input[type="color"]';
  let pointerDownTarget: Node | null = null;
  window.addEventListener('mousedown', (event) => (pointerDownTarget = event.target as Node | null), true);
  window.addEventListener('mouseup', () => (pointerDownTarget = null), true);
  window.addEventListener('keydown', () => (pointerDownTarget = null), true);
  window.addEventListener(
    'focusin',
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !pointerDownTarget || !target.contains(pointerDownTarget)) return;
      if (target.isContentEditable || !target.matches(clickWithoutFocusSelector)) return;
      target.blur();
    },
    true,
  );

  ipcRenderer.on(
    'basil:window-visibility',
    (_event, detail: { visible: boolean; blueprintReveal: boolean }) => {
      window.dispatchEvent(new CustomEvent('basil-window-visibility', { detail }));
    },
  );
}
