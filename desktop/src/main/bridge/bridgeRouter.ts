import { ALLOWED_BRIDGE_HANDLERS } from '../../shared/bridgeAllowlist';
import { WindowVerb } from '../../shared/windowManifest';
import { externalUrlAction } from './openPolicy';

export interface BridgeMessageEnvelope {
  windowId: string;
  handlerName: string;
  payload: unknown;
}

export interface BridgeRouterDependencies {
  applyWindowVerb: (windowId: string, verb: WindowVerb) => boolean;
  minimizeWindow?: (windowId: string) => boolean;
  setWindowPinned?: (windowId: string, pinned: boolean) => boolean;
  toggleCollapse?: (windowId: string, compactSize?: { width: number; height: number }) => boolean;
  setCollapsed?: (windowId: string, collapsed: boolean, size?: { width: number; height: number }) => boolean;
  resizeToRequest?: (
    windowId: string,
    size: { width: number; height: number },
    mode: 'content' | 'layout',
    minimumWidth?: number,
  ) => boolean;
  onModelPickerRequest?: (
    windowId: string,
    handlerName: string,
    models: ModelPickerItem[],
    selectedModelId: string | null,
    pageAnchor: { x: number; y: number; width: number; height: number },
  ) => void;
  openWindow: (kind: string, query?: Record<string, string>) => void;
  forwardToNativeHelper: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  logRendererMessage: (windowId: string, payload: unknown) => void;
  openExternalUrl?: (url: string) => Promise<void>;
  openFilePath?: (filePath: string) => Promise<void>;
  revealInFolder?: (filePath: string) => void;
  copyTextToClipboard?: (text: string) => void;
  /** `MarkdownUtils.markdownToAttributedString`: the rendered plain text, plus RTF when the text has markdown. */
  copyRichTextToClipboard?: (markdown: string) => void;
  openFileDialog?: (
    windowId: string,
    options: Record<string, unknown>,
  ) => Promise<string[] | null>;
  openTransientPopover?: (
    openerWindowId: string,
    kind: 'modelPicker' | 'transcriptionError',
    anchor: { x: number; y: number; width: number; height: number },
    data: Record<string, unknown>,
  ) => void;
  commitTransientPopover?: (result: Record<string, unknown>) => void;
  checkForUpdates?: () => void;
  onRendererReady?: (windowId: string, handlerName: string, body: Record<string, unknown>) => void;
  onBridgeIntent?: (windowId: string, handlerName: string, body: Record<string, unknown>) => void;
  onPreviewFile?: (windowId: string, handlerName: string, requestId: string, filePath: string) => void;
  onClearFilePreview?: (requestId: string) => void;
  onCheckFilePreviewAvailability?: (
    windowId: string,
    handlerName: string,
    requestId: string,
    paths: string[],
  ) => void;
  onOpenFilePreviewWindow?: (filePath: string, agentTaskId?: string, rootTaskId?: string) => void;
  /** The result widget and the Home board ask for a preview window; the board's request carries no root task or canonical path. */
  onOpenLocalWebPreview?: (windowId: string, body: Record<string, unknown>) => void;
  callWindowGlobal?: (windowId: string, globalPath: string, args: unknown[]) => void;
}

export interface ModelPickerItem {
  id: string;
  label: string;
  category?: 'local' | 'api' | 'custom';
}

/**
 * Normalizes the three model-picker request shapes into the transient popover's items: Paprika capture sends `{ id, displayName, category }`, Dill sends `{ id, displayName, isApiModel }`, and Suggestions sends `{ id, displayName, isLocal }`.
 */
export function normalizeModelPickerItems(raw: unknown): ModelPickerItem[] {
  if (!Array.isArray(raw)) return [];
  const items: ModelPickerItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const model = entry as Record<string, unknown>;
    if (typeof model.id !== 'string' || !model.id) continue;
    const label =
      typeof model.displayName === 'string'
        ? model.displayName
        : typeof model.label === 'string'
          ? model.label
          : model.id;
    let category: ModelPickerItem['category'];
    if (model.category === 'local' || model.category === 'api' || model.category === 'custom') {
      category = model.category;
    } else if (typeof model.isApiModel === 'boolean') {
      category = model.isApiModel ? 'api' : 'local';
    } else if (typeof model.isLocal === 'boolean') {
      category = model.isLocal ? 'local' : 'api';
    }
    items.push(category ? { id: model.id, label, category } : { id: model.id, label });
  }
  return items;
}

function readAnchorRect(raw: unknown): { x: number; y: number; width: number; height: number } {
  const rect = (raw ?? {}) as Record<string, unknown>;
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  return { x: num(rect.x), y: num(rect.y), width: num(rect.width), height: num(rect.height) };
}

export interface BridgeDispatchResult {
  accepted: boolean;
  reason?: string;
}

/**
 * Mirrors Basil's BridgeOpenPolicy: only safe http/https/mailto schemes may open externally.
 */
export function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

/**
 * Strict allowlist-enforcing IPC bridge router for all 52+ Basil renderer-to-host channels.
 * Never returns or touches `host_token`.
 */
/** Intents whose names match a generic case below but which the bridge's own host must handle, because it answers the page's request or carries state the generic action drops. */
const HOST_OWNED_INTENTS: Readonly<Record<string, ReadonlySet<string>>> = {
  basilConnectionsSettingsBridge: new Set(['requestChooseConnectionIconFile', 'requestChooseWorkspaceFolder', 'requestOpenExternalUrl']),
  basilHomeSettingsBridge: new Set(['openSetupAssistant', 'openPowerUserGuide', 'revealDiagnosticLogs']),
  basilWritingExamplesSettingsBridge: new Set(['copySampleToClipboard']),
  basilProfileEditor: new Set(['close', 'minimize']),
};

export class BridgeRouter {
  constructor(private readonly deps: BridgeRouterDependencies) {}

  handleMessage(envelope: BridgeMessageEnvelope): BridgeDispatchResult {
    if (!ALLOWED_BRIDGE_HANDLERS.has(envelope.handlerName)) {
      return { accepted: false, reason: `Handler not allowlisted: ${envelope.handlerName}` };
    }

    if (envelope.handlerName === 'jsLog' || envelope.handlerName.endsWith('Log')) {
      this.deps.logRendererMessage(envelope.windowId, envelope.payload);
      return { accepted: true };
    }

    const body = (envelope.payload ?? {}) as Record<string, unknown>;
    if (envelope.handlerName === 'transientPopoverBridge') {
      this.deps.commitTransientPopover?.(body);
      return { accepted: true };
    }

    const action =
      typeof body.action === 'string'
        ? body.action
        : typeof body.type === 'string'
          ? body.type
          : '';

    // The transcription widget's controller owns every intent but the handshake, including close, copy, and minimize, which mean something specific for that widget.
    if (envelope.handlerName === 'transcriptionWidgetBridge' && action !== 'reactReady') {
      if (action !== 'requestResize') this.deps.onBridgeIntent?.(envelope.windowId, envelope.handlerName, body);
      return { accepted: true };
    }
    // Dill's controller owns its resize (top-right anchored), minimize, pin, copy, and links; the handshake and the model picker stay shared.
    if (envelope.handlerName === 'assistantSessionBridge' && action !== 'reactReady' && action !== 'showNativeModelPicker') {
      this.deps.onBridgeIntent?.(envelope.windowId, envelope.handlerName, body);
      return { accepted: true };
    }
    // The model download panel's controller validates the protocol version and resize range, and resizes from the bottom-right corner.
    // The setup pages post `{name, payload, requestId}` and the resume toast checks its protocol version, so their hosts own every message.
    if (
      envelope.handlerName === 'modelDownloadPanelBridge' ||
      envelope.handlerName === 'meetingDetectedPanelBridge' ||
      envelope.handlerName === 'setupAssistant' ||
      envelope.handlerName === 'setupAssistantResumeToastBridge' ||
      envelope.handlerName === 'powerUserGuidePanelBridge' ||
      envelope.handlerName === 'audioFileUploadBridge' ||
      envelope.handlerName === 'localWebPreviewBridge'
    ) {
      this.deps.onBridgeIntent?.(envelope.windowId, envelope.handlerName, body);
      return { accepted: true };
    }
    if (HOST_OWNED_INTENTS[envelope.handlerName]?.has(action)) {
      this.deps.onBridgeIntent?.(envelope.windowId, envelope.handlerName, body);
      return { accepted: true };
    }

    switch (action) {
      case 'rendererReady':
      case 'reactReady':
      case 'basilBoardReady':
      case 'captureInputReady':
      case 'resultWidgetReady':
      case 'ambientPanelReady':
      case 'historyWidgetReady':
      case 'ready':
        this.deps.onRendererReady?.(envelope.windowId, envelope.handlerName, body);
        return { accepted: true };
      case 'drawnIn':
      case 'basilBoardThemeApplied':
      case 'widgetHeaderDragGeometry':
      case 'reportFilePreviewChromeHeight':
      case 'setInlineNativePreviewFrame':
      case 'hideInlineNativePreview':
      case 'clearInlineNativePreview':
        return { accepted: true };
      case 'closeWindow':
      case 'closeWidget':
      case 'requestWindowClose':
      case 'dismiss':
      case 'close':
        this.deps.applyWindowVerb(envelope.windowId, 'close');
        return { accepted: true };
      case 'minimizeWindow':
      case 'requestWindowMinimize':
      case 'minimizeWidget':
      case 'minimize':
        this.deps.minimizeWindow?.(envelope.windowId);
        return { accepted: true };
      case 'hideWindow':
      case 'hide':
        this.deps.applyWindowVerb(envelope.windowId, 'hide');
        return { accepted: true };
      case 'collapseWindow':
      case 'requestWindowCollapse':
      case 'collapse':
        this.deps.applyWindowVerb(envelope.windowId, 'collapse');
        return { accepted: true };
      case 'expandWindow':
      case 'requestWindowExpand':
      case 'expand':
        this.deps.applyWindowVerb(envelope.windowId, 'expand');
        return { accepted: true };
      case 'toggleCollapsePanel': {
        const size = body.compactSize as { width?: number; height?: number } | undefined;
        const compact =
          size && typeof size.width === 'number' && typeof size.height === 'number'
            ? { width: size.width, height: size.height }
            : undefined;
        this.deps.toggleCollapse?.(envelope.windowId, compact);
        return { accepted: true };
      }
      case 'toggleWindowCollapse':
      case 'toggleChromeCollapse':
        // The capture window collapses to a header measured by the page, so its controller owns the size.
        if (envelope.handlerName === 'agentTaskCaptureBridge') {
          this.deps.onBridgeIntent?.(envelope.windowId, envelope.handlerName, body);
        } else {
          this.deps.setCollapsed?.(envelope.windowId, body.collapsed === true);
        }
        return { accepted: true };
      case 'requestResize': {
        const width = typeof body.width === 'number' ? body.width : NaN;
        const height = typeof body.height === 'number' ? body.height : NaN;
        if (envelope.handlerName === 'agentTaskBridge') {
          // The result widget's collapse and expand go through its collapse controller, which shrinks the window to the requested compact size and restores the saved frame.
          if (body.resizeIntent === 'collapsed' || body.resizeIntent === 'expanded') {
            const size = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? { width, height } : undefined;
            this.deps.setCollapsed?.(envelope.windowId, body.resizeIntent === 'collapsed', size);
            return { accepted: true };
          }
          const minimumWidth = typeof body.minimumWidth === 'number' && Number.isFinite(body.minimumWidth) ? body.minimumWidth : undefined;
          this.deps.resizeToRequest?.(envelope.windowId, { width, height }, body.resizeIntent === 'layout' ? 'layout' : 'content', minimumWidth);
          return { accepted: true };
        }
        this.deps.resizeToRequest?.(envelope.windowId, { width, height }, 'layout');
        return { accepted: true };
      }
      case 'setWindowPinned':
      case 'requestWindowPinned':
        this.deps.setWindowPinned?.(envelope.windowId, Boolean(body.pinned ?? body.isPinned));
        return { accepted: true };
      case 'openConversationThreadWindow': {
        const conversationId = String(body.conversationId ?? '');
        this.deps.openWindow('conversation', conversationId ? { conversationId } : undefined);
        return { accepted: true };
      }
      case 'copyToClipboard': {
        const text = typeof body.text === 'string' ? body.text : '';
        if (text) this.deps.copyTextToClipboard?.(text);
        return { accepted: true };
      }
      case 'copyRichTextToClipboard': {
        const text = typeof body.text === 'string' ? body.text : '';
        if (text) this.deps.copyRichTextToClipboard?.(text);
        return { accepted: true };
      }
      case 'pickHomeFiles':
        if (envelope.handlerName === 'basilBoardBridge') this.deps.onBridgeIntent?.(envelope.windowId, envelope.handlerName, body);
        else void this.deps.openFileDialog?.(envelope.windowId, { multiple: true });
        return { accepted: true };
      case 'openSettings':
        this.deps.openWindow(
          'settings',
          typeof body.tab === 'string' ? { tab: body.tab } : undefined,
        );
        return { accepted: true };
      case 'openSetupAssistant':
        this.deps.openWindow('setupAssistant');
        return { accepted: true };
      case 'openPowerUserGuide':
        this.deps.openWindow('powerUserGuide');
        return { accepted: true };
      case 'openWindow':
        if (typeof body.windowKind === 'string') {
          this.deps.openWindow(body.windowKind);
        }
        return { accepted: true };
      case 'previewFile': {
        const requestId = typeof body.requestId === 'string' ? body.requestId : '';
        const filePath = typeof body.path === 'string' ? body.path : '';
        if (requestId && filePath) {
          this.deps.onPreviewFile?.(envelope.windowId, envelope.handlerName, requestId, filePath);
        }
        return { accepted: true };
      }
      case 'clearFilePreview': {
        const requestId = typeof body.requestId === 'string' ? body.requestId : '';
        if (requestId) this.deps.onClearFilePreview?.(requestId);
        return { accepted: true };
      }
      case 'checkFilePreviewAvailability': {
        const requestId = typeof body.requestId === 'string' ? body.requestId : '';
        const paths = Array.isArray(body.paths)
          ? body.paths.filter((p): p is string => typeof p === 'string')
          : [];
        if (requestId) {
          this.deps.onCheckFilePreviewAvailability?.(envelope.windowId, envelope.handlerName, requestId, paths);
        }
        return { accepted: true };
      }
      case 'openFile':
        if (typeof body.path === 'string' && body.path) {
          void this.deps.openFilePath?.(body.path);
        }
        return { accepted: true };
      case 'openContainingFolder':
      case 'revealDiagnosticLogs':
        if (typeof body.path === 'string' && body.path) {
          this.deps.revealInFolder?.(body.path);
        }
        return { accepted: true };
      case 'openFilePreviewWindow':
        if (typeof body.path === 'string' && body.path) {
          this.deps.onOpenFilePreviewWindow?.(
            body.path,
            typeof body.agentTaskId === 'string' ? body.agentTaskId : undefined,
            typeof body.rootTaskId === 'string' ? body.rootTaskId : undefined,
          );
        }
        return { accepted: true };
      case 'openLocalWebPreview':
        this.deps.onOpenLocalWebPreview?.(envelope.windowId, body);
        return { accepted: true };
      case 'copySampleToClipboard': {
        const text =
          typeof body.content === 'string'
            ? body.content
            : typeof body.text === 'string'
              ? body.text
              : '';
        if (text) {
          this.deps.copyTextToClipboard?.(text);
        }
        return { accepted: true };
      }
      case 'openExternalUrl':
      case 'openUrl':
      case 'requestOpenExternalUrl': {
        const url = typeof body.url === 'string' ? body.url : '';
        if (externalUrlAction(url) === 'refuse') {
          return { accepted: false, reason: `Disallowed external URL scheme: ${url}` };
        }
        void this.deps.openExternalUrl?.(url);
        return { accepted: true };
      }
      case 'openFileDialog':
      case 'selectFiles':
      case 'selectFolder':
        void this.deps.openFileDialog?.(envelope.windowId, {
          ...body,
          directory: action === 'selectFolder' || body.directory === true,
        });
        return { accepted: true };
      case 'showModelPicker':
      case 'showNativeModelPicker':
        this.deps.onModelPickerRequest?.(
          envelope.windowId,
          envelope.handlerName,
          normalizeModelPickerItems(body.models),
          typeof body.selectedModelId === 'string' ? body.selectedModelId : null,
          readAnchorRect(body.anchorRect ?? body.anchor),
        );
        return { accepted: true };
      case 'showTranscriptionError': {
        const anchor = (body.anchor ?? { x: 100, y: 100, width: 120, height: 32 }) as {
          x: number;
          y: number;
          width: number;
          height: number;
        };
        this.deps.openTransientPopover?.(envelope.windowId, 'transcriptionError', anchor, body);
        return { accepted: true };
      }
      case 'checkForUpdates':
        this.deps.checkForUpdates?.();
        return { accepted: true };
      default:
        this.deps.onBridgeIntent?.(envelope.windowId, envelope.handlerName, body);
        return { accepted: true };
    }
  }
}
