import { clipboard, ClipboardItem, dialog, ipcMain, Menu, screen, shell } from 'electron';
import { BridgeRouter } from './bridgeRouter';
import { dispatchDroppedFiles } from './fileDropDispatcher';
import { openExternalUrl, openLocalFile } from './openPolicy';
import type { FilePreviewService } from '../agentTaskResult/filePreviewService';
import { parseLocalWebPreviewRequest } from '../localWebPreview/localWebPreviewLogic';
import { richClipboardContent } from '../meeting/meetingClipboard';
import { modelPickerMenuTemplate, modelPickerPopoverSize } from '../transcription/modelPickerMenu';
import type { NativeHelperClient } from '../nativeHelper/nativeHelperClient';
import type { TransientPopoverHost } from '../windows/popoverHost';
import type { RendererInitCoordinator } from './rendererInitCoordinator';
import type { SetupBundle } from '../setup/setupBundle';
import type { TranscriptionWidgetHost } from '../transcription/transcriptionWidgetHost';
import type { WindowManager } from '../windows/windowManager';

export interface BridgeRouterWiringDeps {
  windowManager: WindowManager;
  popoverHost: TransientPopoverHost;
  filePreviewService: FilePreviewService;
  helper: NativeHelperClient;
  transcription: TranscriptionWidgetHost;
  checkForUpdates: () => void;
  rendererInit: () => RendererInitCoordinator | null;
  setupBundle: () => SetupBundle | null;
  backendCredentials: () => { token: string | null; port: string };
  onStartupDrawnIn: () => void;
}

const filePreviewGlobalForHandler = (handlerName: string): string =>
  handlerName === 'basilBoardBridge' ? 'window.basilBoardBridge' : 'window.basilAgentTask';

function pageMessageAction(body: unknown): string | null {
  if (typeof body === 'string') return body;
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  for (const key of ['action', 'type', 'name']) {
    if (typeof record[key] === 'string') return record[key] as string;
  }
  return null;
}

/** Builds the page bridge router and installs the IPC channels every Basil page uses to reach it. */
export function installBridgeRouter(deps: BridgeRouterWiringDeps): BridgeRouter {
  const { windowManager, popoverHost, filePreviewService, helper, transcription } = deps;
  const rendererInit = deps.rendererInit;

  const bridgeRouter = new BridgeRouter({
    applyWindowVerb: (windowId, verb) => windowManager.applyVerb(windowId, verb),
    minimizeWindow: (windowId) => windowManager.minimizeWindow(windowId),
    setWindowPinned: (windowId, pinned) => windowManager.setWindowPinned(windowId, pinned),
    toggleCollapse: (windowId, compactSize) => windowManager.toggleCollapse(windowId, compactSize),
    setCollapsed: (windowId, collapsed, size) =>
      collapsed ? windowManager.setCollapsed(windowId, true, size) : windowManager.setCollapsed(windowId, false, undefined, size ? { overrideExpandedSize: size } : {}),
    resizeToRequest: (windowId, size, mode, minimumWidth) => windowManager.resizeToRequest(windowId, size, mode, minimumWidth),
    onModelPickerRequest: (windowId, handlerName, models, selectedModelId, pageAnchor) => {
      if (models.length === 0) return;
      const select = (modelId: string) => rendererInit()?.handleModelSelected(windowId, handlerName, modelId);
      if (handlerName === 'ambientSuggestionsBridge') {
        const owner = windowManager.browserWindowFor(windowId);
        if (!owner) return;
        Menu.buildFromTemplate(modelPickerMenuTemplate(models, selectedModelId, select)).popup({
          window: owner,
          x: Math.round(pageAnchor.x),
          y: Math.round(pageAnchor.y + pageAnchor.height),
        });
        return;
      }
      const buttonAnchor = windowManager.pageRectToScreen(windowId, pageAnchor);
      if (!buttonAnchor) return;
      const pointer = screen.getCursorScreenPoint();
      const anchor = handlerName === 'agentTaskCaptureBridge' ? { x: pointer.x, y: pointer.y, width: 1, height: 1 } : buttonAnchor;
      const theme = rendererInit()?.getTheme();
      popoverHost.open(
        anchor,
        {
          kind: 'modelPicker',
          data: { models, ...(selectedModelId ? { selectedModelId } : {}), theme, fonts: rendererInit()?.getFonts() },
          size: modelPickerPopoverSize(models.length),
          preferredEdge: 'above',
          ...(theme ? { backgroundColor: theme.backgroundPrimary } : {}),
        },
        (result) => {
          if (result.action === 'selectModel' && typeof result.modelId === 'string') select(result.modelId);
        },
      );
    },
    openWindow: (kind, query) => {
      if (kind === 'agentTaskCapture') {
        void rendererInit()?.agentTaskCaptureBundle?.window.show();
        return;
      }
      if (kind === 'transcriptionWidget') {
        void transcription.show(false);
        return;
      }
      const setupBundle = deps.setupBundle();
      if (kind === 'setupAssistant' && setupBundle) {
        void setupBundle.flow.presentAssistant();
        return;
      }
      if (rendererInit()?.openOwnedWindow(kind)) return;
      windowManager.openOrFocus(kind, query);
    },
    forwardToNativeHelper: (method, params) => helper.request(method, params),
    logRendererMessage: (windowId, payload) => {
      // eslint-disable-next-line no-console
      console.debug(`[Renderer:${windowId}]`, payload);
    },
    openExternalUrl: async (url) => {
      await openExternalUrl(url);
    },
    openFilePath: async (filePath) => {
      await openLocalFile(filePath);
    },
    revealInFolder: (filePath) => {
      shell.showItemInFolder(filePath);
    },
    copyTextToClipboard: (text) => {
      clipboard.writeText(text);
    },
    copyRichTextToClipboard: (markdown) => {
      const content = richClipboardContent(markdown, true);
      clipboard.clear();
      void clipboard.write([new ClipboardItem(content.rtf ? { 'text/plain': content.text, 'text/rtf': content.rtf } : { 'text/plain': content.text })]);
    },
    openFileDialog: async (windowId, options) => {
      const properties: Array<'openFile' | 'openDirectory' | 'multiSelections'> = options.directory === true ? ['openDirectory'] : ['openFile'];
      if (options.multiple === true) properties.push('multiSelections');
      const result = await dialog.showOpenDialog({ properties });
      const paths = result.canceled ? null : result.filePaths;
      windowManager.sendHostDispatchToWindow(windowId, 'onFileDialogResult', [paths]);
      if (paths) windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onFilesPicked', [paths]);
      return paths;
    },
    openTransientPopover: (openerWindowId, kind, anchor, data) => {
      const theme = rendererInit()?.getTheme();
      const payload = {
        kind,
        data: { ...data, theme, fonts: rendererInit()?.getFonts() },
        ...(kind === 'transcriptionError' ? { size: { width: 240, height: 96 }, preferredEdge: 'below' as const } : {}),
        ...(theme ? { backgroundColor: theme.backgroundPrimary } : {}),
      };
      popoverHost.open(anchor, payload, (result) => {
        windowManager.sendHostDispatchToWindow(openerWindowId, 'onTransientPopoverResult', [result]);
      });
    },
    commitTransientPopover: (result) => {
      popoverHost.commitResult(result);
    },
    checkForUpdates: () => deps.checkForUpdates(),
    callWindowGlobal: (windowId, globalPath, args) => {
      windowManager.callWindowGlobal(windowId, globalPath, args);
    },
    onRendererReady: (windowId, handlerName, body) => {
      rendererInit()?.handleRendererReady(windowId, handlerName, body);
    },
    onBridgeIntent: (windowId, handlerName, body) => {
      rendererInit()?.handleBridgeIntent(windowId, handlerName, body);
    },
    onPreviewFile: (windowId, handlerName, requestId, filePath) => {
      const ns = filePreviewGlobalForHandler(handlerName);
      const payload = filePreviewService.previewFile(requestId, filePath, (updated) => {
        windowManager.callWindowGlobal(windowId, `${ns}.onFilePreviewUpdated`, [updated]);
      });
      windowManager.callWindowGlobal(windowId, `${ns}.onFilePreviewReady`, [payload]);
    },
    onClearFilePreview: (requestId) => {
      filePreviewService.clearPreview(requestId);
    },
    onCheckFilePreviewAvailability: (windowId, handlerName, requestId, paths) => {
      const ns = filePreviewGlobalForHandler(handlerName);
      const availablePaths = filePreviewService.checkAvailability(paths);
      windowManager.callWindowGlobal(windowId, `${ns}.onFilePreviewAvailability`, [{ requestId, availablePaths }]);
    },
    onOpenFilePreviewWindow: (filePath, agentTaskId, rootTaskId) => {
      rendererInit()?.openFilePreviewWindow({ path: filePath, agentTaskId, rootTaskId });
    },
    onOpenLocalWebPreview: (windowId, body) => {
      const request = parseLocalWebPreviewRequest(body);
      if (!request) return;
      if (windowManager.getRecord(windowId)?.spec.id === 'basilBoard') {
        delete request.rootTaskId;
        delete request.canonicalPath;
      }
      rendererInit()?.openLocalWebPreview(request);
    },
  });

  ipcMain.on('basil:get-window-bootstrap', (event) => {
    event.returnValue = windowManager.getBootstrapForWebContents(event.sender.id);
  });

  // Strictly the webview token; the host token never crosses IPC to any renderer.
  ipcMain.handle('basil:backend-credentials', () => deps.backendCredentials());

  ipcMain.on('basil:bridge-message', (event, envelope) => {
    const bootstrap = windowManager.getBootstrapForWebContents(event.sender.id);
    if (!bootstrap || !envelope || typeof envelope !== 'object') return;
    bridgeRouter.handleMessage({ ...envelope, windowId: bootstrap.windowId });
    const action = pageMessageAction(envelope.payload);
    windowManager.notePageMessage(bootstrap.windowId, envelope.handlerName, action);
    if (action === 'drawnIn' && envelope.handlerName === 'startupLoadingWindowBridge') deps.onStartupDrawnIn();
  });

  ipcMain.on('basil:files-dropped', (event, message) => {
    const bootstrap = windowManager.getBootstrapForWebContents(event.sender.id);
    if (!bootstrap || !message || typeof message !== 'object') return;
    dispatchDroppedFiles(bootstrap.windowId, (message as { paths?: unknown }).paths, {
      windowKind: (windowId) => windowManager.getWindowKind(windowId),
      takeBoardDropCallback: (windowId) => rendererInit()?.basilBoardHost?.takeFileDropCallback(windowId),
      addCaptureReferencePaths: (windowId, paths) => rendererInit()?.agentTaskCaptureBundle?.window.addReferencePaths(windowId, paths) ?? false,
      addFollowUpCapturePaths: (windowId, paths) => rendererInit()?.agentTaskCaptureBundle?.followUps.addDroppedPaths(windowId, paths) ?? false,
      callWindowGlobal: (windowId, globalPath, args) => windowManager.callWindowGlobal(windowId, globalPath, args),
    });
  });

  return bridgeRouter;
}
