import { BrowserWindow, screen, WebContents, WebContentsView } from 'electron';
import path from 'node:path';
import {
  computeContentResizeBounds,
  computeLayoutResizeBounds,
  Rect,
  Size,
} from '../../shared/windowCollapseGeometry';
import { ALLOWED_BRIDGE_HANDLERS } from '../../shared/bridgeAllowlist';
import { WINDOW_MANIFEST_BY_ID, WindowSpec, WindowVerb } from '../../shared/windowManifest';
import { buildHardenedWindowOptions } from '../../shared/windowOptions';
import { buildLoopbackCredentialShimScript } from '../../preload/credentialShim';
import { WindowGlides } from './windowGlide';
import { WindowRevealGate } from './windowReveal';
import { ACTIVE_DISPLAY_WINDOW_KINDS, BOTTOM_RIGHT_WINDOW_KINDS, bottomRightPlacement, placementOnActiveDisplay } from './activeDisplayPlacement';
import { applyWindowCollapse, type CollapseOptions, type CollapseState } from './windowCollapse';
import { navigationReplacesPage } from './rendererReadiness';
import { attachWindowTrace, traceWindow } from './windowTrace';

export { buildHardenedWindowOptions };

const SAFE_WINDOW_GLOBAL_RE = /^window\.basil[A-Za-z0-9_.]+$/;

export interface ManagedWindowRecord {
  windowId: string;
  spec: WindowSpec;
  browserWindow: BrowserWindow;
  collapsed: boolean;
  collapseState: CollapseState | null;
  pinned: boolean;
  /** Last visibility sent to the page, so the blueprint reveal replays only when the window really went out of sight. */
  lastReportedVisible: boolean | null;
  pendingQuery?: Record<string, string>;
}

const CAPTURE_SCREEN_MARGIN = 20;

/** A page hosted inside another window's content area, like `AgentTaskResultEmbeddedHost` and `MeetingAssistantEmbeddedHost` inside the Board. */
export interface OpenWindowOptions {
  launcherWindowId?: string;
}

interface EmbeddedViewRecord {
  windowId: string;
  spec: WindowSpec;
  hostWindowId: string;
  view: WebContentsView;
  insets: EmbeddedInsets;
  detachLayout: () => void;
}

/** With `trailingWidth`, the view keeps that width against the right inset and `left` is ignored. */
export interface EmbeddedInsets {
  top: number;
  left: number;
  right: number;
  bottom: number;
  trailingWidth?: number;
}

function embeddedBounds(insets: EmbeddedInsets, width: number, height: number) {
  const { top, right, bottom, trailingWidth } = insets;
  const left = trailingWidth === undefined ? insets.left : Math.max(0, width - right - trailingWidth);
  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.max(0, Math.round(width - left - right)),
    height: Math.max(0, Math.round(height - top - bottom)),
  };
}

export interface WindowManagerOptions {
  preloadPath: string;
  getWebviewToken: () => string | null;
  getBackendPort: () => string;
  getTextScale: () => number;
  getBlueprintReveal?: () => boolean;
  getDateDisplay: () => Record<string, unknown>;
  /** A page global a window kind reads at document start, as Swift's per-window `WKUserScript` config does. */
  getPageConfig?: (windowKind: string) => { global: string; value: Record<string, unknown> } | null;
  getInitialRootStyle?: () => Record<string, string> | null;
}

export class WindowManager {
  private readonly windows = new Map<string, ManagedWindowRecord>();
  private readonly glides = new WindowGlides();
  private readonly reveals = new WindowRevealGate();
  private readonly embeddedViews = new Map<string, EmbeddedViewRecord>();
  private readonly windowsChangedListeners = new Set<() => void>();
  private readonly readyState = new Map<string, { ready: boolean; queue: Array<[string, unknown[]]> }>();
  private readonly pageLoadedListeners = new Set<(windowId: string) => void>();
  private readonly presentationClosedListeners = new Set<(windowId: string) => void>();
  private readonly bootstrapByWebContentsId = new Map<
    number,
    {
      windowId: string;
      windowKind: string;
      allowedHandlers: readonly string[];
      blueprintReveal: boolean;
      documentDataset?: Record<string, string>;
    }
  >();
  private instanceSeq = 0;

  constructor(private readonly options: WindowManagerOptions) {}

  registerTransientWebContents(webContentsId: number): () => void {
    this.bootstrapByWebContentsId.set(webContentsId, {
      windowId: `transientPopover:${webContentsId}`,
      windowKind: 'transientPopover',
      allowedHandlers: ['transientPopoverBridge', 'jsLog'],
      blueprintReveal: false,
    });
    return () => {
      this.bootstrapByWebContentsId.delete(webContentsId);
    };
  }

  getBootstrapForWebContents(webContentsId: number) {
    const entry = this.bootstrapByWebContentsId.get(webContentsId);
    if (!entry) return null;
    return {
      windowId: entry.windowId,
      windowKind: entry.windowKind,
      allowedHandlers: entry.allowedHandlers.filter((name) => ALLOWED_BRIDGE_HANDLERS.has(name)),
      blueprintReveal: entry.blueprintReveal && (this.options.getBlueprintReveal?.() ?? false),
      textScale: this.options.getTextScale(),
      dateDisplay: this.options.getDateDisplay(),
      initialWebviewToken: this.options.getWebviewToken(),
      initialBackendPort: this.options.getBackendPort(),
      documentDataset: entry.documentDataset ?? {},
      pageConfig: this.options.getPageConfig?.(entry.windowKind) ?? null,
      initialRootStyle: this.options.getInitialRootStyle?.() ?? null,
    };
  }

  getRecord(windowId: string): ManagedWindowRecord | undefined {
    return this.windows.get(windowId);
  }

  /** The window kind for a top-level window or an embedded view. */
  getWindowKind(windowId: string): string | undefined {
    return this.windows.get(windowId)?.spec.id ?? this.embeddedViews.get(windowId)?.spec.id;
  }

  isEmbeddedView(windowId: string): boolean {
    return this.embeddedViews.has(windowId);
  }

  listEmbeddedViewIds(): string[] {
    return [...this.embeddedViews.keys()];
  }

  embeddedViewIdFor(hostWindowId: string, kind: string): string | undefined {
    for (const record of this.embeddedViews.values()) {
      if (record.hostWindowId === hostWindowId && record.spec.id === kind) return record.windowId;
    }
    return undefined;
  }

  /**
   * Hosts `kind`'s page inside `hostWindowId`'s content area, inset by the host's chrome, and keeps it sized with the host. `documentDataset` is applied to `<html>` before the page runs, as the Swift hosts' `prepareEmbeddedPresentation` user scripts do.
   */
  embedView(
    hostWindowId: string,
    kind: string,
    insets: EmbeddedInsets,
    documentDataset: Record<string, string>,
    query?: Record<string, string>,
  ): string | null {
    const host = this.windows.get(hostWindowId);
    const spec = WINDOW_MANIFEST_BY_ID.get(kind);
    if (!host || host.browserWindow.isDestroyed() || !spec) return null;
    const existing = this.embeddedViewIdFor(hostWindowId, kind);
    if (existing) return existing;

    const windowId = `${kind}@${hostWindowId}`;
    const webPreferences = buildHardenedWindowOptions(spec, path.resolve(this.options.preloadPath)).webPreferences;
    const view = new WebContentsView({ webPreferences });
    view.setBackgroundColor('#00000000');
    host.browserWindow.contentView.addChildView(view);

    const layout = () => {
      if (host.browserWindow.isDestroyed()) return;
      const [width, height] = host.browserWindow.getContentSize();
      view.setBounds(embeddedBounds(record.insets, width, height));
    };
    host.browserWindow.on('resize', layout);
    const onHostClosed = () => this.removeEmbeddedView(windowId);
    host.browserWindow.once('closed', onHostClosed);

    const record: EmbeddedViewRecord = {
      windowId,
      spec,
      hostWindowId,
      view,
      insets,
      detachLayout: () => {
        if (!host.browserWindow.isDestroyed()) {
          host.browserWindow.removeListener('resize', layout);
          host.browserWindow.removeListener('closed', onHostClosed);
        }
      },
    };
    this.embeddedViews.set(windowId, record);
    const webContentsId = view.webContents.id;
    this.bootstrapByWebContentsId.set(webContentsId, {
      windowId,
      windowKind: spec.id,
      allowedHandlers: spec.allowedHandlers,
      blueprintReveal: false,
      documentDataset,
    });
    view.webContents.on('console-message', ({ level, message, lineNumber: line, sourceId }) => {
      if (level === 'warning' || level === 'error') {
        // eslint-disable-next-line no-console
        console.error(`[Renderer:${windowId}] (${sourceId}:${line}) ${message}`);
      }
    });
    view.webContents.on('dom-ready', () => {
      void view.webContents.executeJavaScript(buildLoopbackCredentialShimScript(), true);
    });
    view.webContents.on('did-start-navigation', (details) => {
      if (navigationReplacesPage(details)) this.markRendererLoading(windowId);
    });
    view.webContents.on('did-finish-load', () => this.notifyPageLoaded(windowId));
    view.webContents.once('destroyed', () => {
      this.bootstrapByWebContentsId.delete(webContentsId);
      // A view embedded again under the same id may already own this slot.
      if (!this.embeddedViews.has(windowId)) this.readyState.delete(windowId);
    });
    layout();
    const params = query ? `?${new URLSearchParams(query).toString()}` : '';
    void view.webContents.loadURL(`basil-app://app/${spec.bundleDir}/${spec.entryHtml}${params}`);
    return windowId;
  }

  setEmbeddedInsets(hostWindowId: string, top: number, left: number): void {
    for (const record of this.embeddedViews.values()) {
      if (record.hostWindowId !== hostWindowId) continue;
      record.insets = { ...record.insets, top, left };
      const host = this.windows.get(hostWindowId);
      if (!host || host.browserWindow.isDestroyed()) continue;
      const [width, height] = host.browserWindow.getContentSize();
      record.view.setBounds(embeddedBounds(record.insets, width, height));
    }
  }

  setEmbeddedViewVisible(windowId: string, visible: boolean): void {
    this.embeddedViews.get(windowId)?.view.setVisible(visible);
  }

  setEmbeddedViewCornerRadius(windowId: string, radius: number): void {
    this.embeddedViews.get(windowId)?.view.setBorderRadius(radius);
  }

  removeEmbeddedView(windowId: string): void {
    const record = this.embeddedViews.get(windowId);
    if (!record) return;
    this.embeddedViews.delete(windowId);
    this.readyState.delete(windowId);
    record.detachLayout();
    const host = this.windows.get(record.hostWindowId);
    if (host && !host.browserWindow.isDestroyed()) host.browserWindow.contentView.removeChildView(record.view);
    if (!record.view.webContents.isDestroyed()) record.view.webContents.close();
    this.notifyPresentationClosed(windowId);
  }

  /** Where a window's or embedded view's page sits on screen, in device-independent pixels, or null while it is hidden, destroyed, or not on screen. An embedded view is measured from its host window's content area. */
  contentScreenBoundsFor(windowId: string): { x: number; y: number; width: number; height: number } | null {
    const record = this.windows.get(windowId);
    if (record) {
      const win = record.browserWindow;
      return win.isDestroyed() || !win.isVisible() ? null : win.getContentBounds();
    }
    const embedded = this.embeddedViews.get(windowId);
    if (!embedded) return null;
    const host = this.windows.get(embedded.hostWindowId)?.browserWindow;
    if (!host || host.isDestroyed() || !host.isVisible() || !embedded.view.getVisible()) return null;
    const hostBounds = host.getContentBounds();
    const viewBounds = embedded.view.getBounds();
    return { x: hostBounds.x + viewBounds.x, y: hostBounds.y + viewBounds.y, width: viewBounds.width, height: viewBounds.height };
  }

  webContentsFor(windowId: string): WebContents | null {
    const record = this.windows.get(windowId);
    if (record) return record.browserWindow.isDestroyed() ? null : record.browserWindow.webContents;
    const embedded = this.embeddedViews.get(windowId);
    if (embedded) return embedded.view.webContents.isDestroyed() ? null : embedded.view.webContents;
    return null;
  }

  listOpenWindowIds(): string[] {
    return [...this.windows.keys()];
  }

  /** `options.launcherWindowId` names the window the person acted in to open this one. Without it the focused Basil window is the launcher. A window opens on its launcher's display, not wherever Electron defaults to. */
  openOrFocus(kind: string, query?: Record<string, string>, options: OpenWindowOptions = {}): ManagedWindowRecord {
    const spec = WINDOW_MANIFEST_BY_ID.get(kind);
    if (!spec) {
      throw new Error(`Unknown Basil window kind: ${kind}`);
    }

    if (!spec.multiInstance) {
      const existing = this.windows.get(spec.id);
      if (existing && !existing.browserWindow.isDestroyed()) {
        existing.pendingQuery = query;
        if (!existing.browserWindow.isVisible()) {
          this.moveToActiveDisplay(existing);
          this.moveToLauncherDisplay(existing, options.launcherWindowId);
        }
        this.applyVerb(existing.windowId, 'show');
        if (spec.id === 'settings') {
          this.navigateSettingsWindow(existing.windowId, query);
        }
        return existing;
      }
    }

    const windowId = spec.multiInstance ? `${spec.id}:${++this.instanceSeq}` : spec.id;
    const browserWindow = new BrowserWindow(
      buildHardenedWindowOptions(spec, path.resolve(this.options.preloadPath)),
    );

    const record: ManagedWindowRecord = {
      windowId,
      spec,
      browserWindow,
      collapsed: false,
      collapseState: null,
      pinned: false,
      lastReportedVisible: null,
      pendingQuery: query,
    };

    if (spec.profile === 'floatingWidget' || spec.profile === 'miniPanel') {
      this.applyFloatingPlacement(record);
    }
    if (spec.id === 'agentTaskCapture') {
      this.placeCaptureWindow(record, query?.modality === 'text');
    }
    this.moveToActiveDisplay(record);
    this.moveToLauncherDisplay(record, options.launcherWindowId);

    const webContentsId = browserWindow.webContents.id;
    this.windows.set(windowId, record);
    this.bootstrapByWebContentsId.set(webContentsId, {
      windowId,
      windowKind: spec.id,
      allowedHandlers: spec.allowedHandlers,
      blueprintReveal: spec.blueprintReveal,
    });

    attachWindowTrace(windowId, browserWindow);
    browserWindow.webContents.on('preload-error', (_event, preloadPath, err) => {
      // eslint-disable-next-line no-console
      console.error(`[BasilDesktop:${windowId}] preload-error (${preloadPath}):`, err);
    });
    browserWindow.webContents.on('did-fail-load', (_event, code, desc, url) => {
      // eslint-disable-next-line no-console
      console.error(`[BasilDesktop:${windowId}] did-fail-load ${code} ${desc} (${url})`);
    });
    browserWindow.webContents.on('console-message', ({ level, message, lineNumber: line, sourceId }) => {
      if (level === 'warning' || level === 'error') {
        // eslint-disable-next-line no-console
        console.error(`[Renderer:${windowId}] (${sourceId}:${line}) ${message}`);
      }
    });
    let initialSettingsNavigationDone = false;
    browserWindow.webContents.on('did-finish-load', () => {
      // eslint-disable-next-line no-console
      console.info(`[BasilDesktop:${windowId}] did-finish-load (${entryUrl})`);
      // A Settings window created for a specific tab opens on Home unless it is told, so the tab requested at creation (or by a later request while it was loading) is applied once the page's shell can take it. The shell holds a request that arrives before it mounts.
      if (spec.id === 'settings' && !initialSettingsNavigationDone) {
        initialSettingsNavigationDone = true;
        this.navigateSettingsWindow(windowId, record.pendingQuery);
      }
      this.notifyPageLoaded(windowId);
    });
    browserWindow.webContents.on('did-start-navigation', (details) => {
      if (navigationReplacesPage(details)) this.markRendererLoading(windowId);
    });
    browserWindow.webContents.on('dom-ready', () => {
      void browserWindow.webContents.executeJavaScript(buildLoopbackCredentialShimScript(), true);
      void browserWindow.webContents.insertCSS(`
        .basil-window-header,
        .window-move-host,
        .model-download-header,
        .model-download-summary,
        .setup-assistant-resume-toast-copy {
          -webkit-app-region: drag !important;
          user-select: none;
        }
        .model-download-dismiss {
          -webkit-app-region: no-drag !important;
        }
        .basil-window-header button,
        .basil-window-header a,
        .basil-window-header input,
        .basil-window-header select,
        .basil-window-header textarea,
        .basil-window-header [role="button"],
        .basil-window-header [role="tab"],
        .basil-window-controls,
        .window-move-host button,
        .window-move-host a,
        .window-move-host input,
        .window-move-host select,
        .window-move-host textarea,
        .window-move-host [role="button"],
        .window-move-host [role="tab"] {
          -webkit-app-region: no-drag !important;
        }
      `);
    });

    // Only explicit verbs and miniaturizing report visibility, as `BlueprintRevealVisibilityReporter` does. Do not listen to raw `hide`/`show`: anything that reaches the page replays the blueprint reveal.
    browserWindow.on('minimize', () => this.emitVisibility(record, false));
    browserWindow.on('restore', () => this.emitVisibility(record, true));
    browserWindow.on('closed', () => {
      this.glides.cancel(windowId);
      this.reveals.forget(windowId);
      this.windows.delete(windowId);
      this.bootstrapByWebContentsId.delete(webContentsId);
      this.readyState.delete(windowId);
      for (const [embeddedId, embedded] of [...this.embeddedViews]) {
        if (embedded.hostWindowId !== windowId) continue;
        this.embeddedViews.delete(embeddedId);
        embedded.detachLayout();
        if (!embedded.view.webContents.isDestroyed()) embedded.view.webContents.close();
        this.notifyPresentationClosed(embeddedId);
      }
      this.notifyPresentationClosed(windowId);
      this.notifyWindowsChanged();
    });

    const params = query ? `?${new URLSearchParams(query).toString()}` : '';
    const entryUrl = `basil-app://app/${spec.bundleDir}/${spec.entryHtml}${params}`;
    void browserWindow.loadURL(entryUrl);

    if (spec.blueprintReveal) this.reveals.hideUntilReady(windowId, browserWindow, spec.allowedHandlers.includes('basilBoardBridge'));
    browserWindow.once('ready-to-show', () => {
      this.applyVerb(windowId, 'show');
    });

    return record;
  }

  minimizeWindow(windowId: string): boolean {
    const record = this.windows.get(windowId);
    if (!record || record.browserWindow.isDestroyed()) return false;
    record.browserWindow.minimize();
    return true;
  }

  /** Port of `NSWindow.applyDesktopPin`: a pinned window stays on the current desktop and stacks like a normal window; an unpinned one floats at its tier and follows the person across every desktop. */
  setWindowPinned(windowId: string, pinned: boolean): boolean {
    const record = this.windows.get(windowId);
    if (!record || record.browserWindow.isDestroyed()) return false;
    record.pinned = pinned;
    this.applyFloatingPlacement(record);
    return true;
  }

  private applyFloatingPlacement(record: ManagedWindowRecord): void {
    const win = record.browserWindow;
    if (record.pinned) {
      win.setAlwaysOnTop(false);
    } else if (record.spec.alertTier) {
      win.setAlwaysOnTop(true, 'modal-panel', -1);
    } else if (record.spec.glanceableTier) {
      win.setAlwaysOnTop(true, 'floating', 2);
    } else {
      win.setAlwaysOnTop(true, 'floating');
    }
    if (process.platform === 'darwin') {
      // Without skipTransformProcessType Electron flips the app to a UI element and back, which resets the Dock icon and reorders windows.
      win.setVisibleOnAllWorkspaces(!record.pinned, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
      // An all-desktops window that Mission Control also lays out is drawn in the preview of every desktop and covers the real windows there. The Swift host avoided that by leaving such windows out of the managed set; Electron keeps them managed, so hide them from Mission Control while they float, and let a pinned window take part like any ordinary window.
      win.setHiddenInMissionControl(!record.pinned);
    }
  }

  private moveToActiveDisplay(record: ManagedWindowRecord): void {
    const workArea = () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    if (BOTTOM_RIGHT_WINDOW_KINDS.has(record.spec.id)) {
      record.browserWindow.setBounds(bottomRightPlacement(record.browserWindow.getBounds(), workArea()));
      return;
    }
    if (!ACTIVE_DISPLAY_WINDOW_KINDS.has(record.spec.id)) return;
    const target = placementOnActiveDisplay(record.browserWindow.getBounds(), workArea());
    if (target) record.browserWindow.setBounds(target);
  }

  /** Brings a window that is about to appear onto the display of the window that launched it, centered there, unless its kind has a placement of its own or its center is already on that display. */
  private moveToLauncherDisplay(record: ManagedWindowRecord, launcherWindowId?: string): void {
    if (ACTIVE_DISPLAY_WINDOW_KINDS.has(record.spec.id) || BOTTOM_RIGHT_WINDOW_KINDS.has(record.spec.id)) return;
    if (record.spec.id === 'agentTaskCapture') return;
    const launcher = this.resolveLauncherWindow(record.windowId, launcherWindowId);
    if (!launcher) return;
    const workArea = screen.getDisplayMatching(launcher.getBounds()).workArea;
    const target = placementOnActiveDisplay(record.browserWindow.getBounds(), workArea);
    if (target) record.browserWindow.setBounds(target);
  }

  /** The named launcher if it is open and visible, otherwise the focused Basil window, otherwise none. */
  private resolveLauncherWindow(openingWindowId: string, launcherWindowId?: string): BrowserWindow | null {
    const usable = (win: BrowserWindow | undefined | null): win is BrowserWindow => Boolean(win && !win.isDestroyed() && win.isVisible());
    const named = launcherWindowId && launcherWindowId !== openingWindowId ? this.windows.get(launcherWindowId)?.browserWindow : undefined;
    if (usable(named)) return named;
    const focused = BrowserWindow.getFocusedWindow();
    const focusedIsBasil = focused !== null && [...this.windows.values()].some((record) => record.browserWindow === focused && record.windowId !== openingWindowId);
    return focusedIsBasil && usable(focused) ? focused : null;
  }

  /** Places a hidden window where it should reappear before a caller shows it directly, as `openOrFocus` does for a hidden window. */
  placeHiddenWindowForReveal(windowId: string): void {
    const record = this.windows.get(windowId);
    if (!record || record.browserWindow.isDestroyed() || record.browserWindow.isVisible()) return;
    this.moveToActiveDisplay(record);
  }

  /** Mirrors `AgentTaskCaptureInputWindowController.positionPanel`: the top right of the screen under the pointer, inset by 20 points. */
  private placeCaptureWindow(record: ManagedWindowRecord, isTextEntryMode: boolean): void {
    const size = this.captureModeSize(isTextEntryMode);
    const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const win = record.browserWindow;
    win.setMinimumSize(size.width, size.height);
    win.setResizable(isTextEntryMode);
    win.setBounds({
      x: workArea.x + workArea.width - size.width - CAPTURE_SCREEN_MARGIN,
      y: workArea.y + CAPTURE_SCREEN_MARGIN,
      width: size.width,
      height: size.height,
    });
  }

  /** `scaledPanelSize`: text below 100% keeps the base size, as `TextScaleStep.windowScale` does. */
  private captureModeSize(isTextEntryMode: boolean): Size {
    const scale = Math.max(1, this.options.getTextScale());
    const base = isTextEntryMode ? { width: 280, height: 235 } : { width: 160, height: 206 };
    return { width: Math.round(base.width * scale), height: Math.round(base.height * scale) };
  }

  toggleCollapse(windowId: string, compactSize?: Size): boolean {
    const record = this.windows.get(windowId);
    if (!record || record.browserWindow.isDestroyed()) return false;
    return this.setCollapsed(windowId, !record.collapsed, compactSize);
  }

  setCollapsed(windowId: string, collapsed: boolean, preferredCompactSize?: Size, options: CollapseOptions = {}): boolean {
    const record = this.windows.get(windowId);
    if (!record || record.browserWindow.isDestroyed()) return false;
    return applyWindowCollapse(record, collapsed, preferredCompactSize, options, this.options.getTextScale(), (target, durationMs) =>
      this.glideBounds(record, target, durationMs),
    );
  }

  isCollapsed(windowId: string): boolean {
    return this.windows.get(windowId)?.collapsed === true;
  }

  /** `requestResize` from a page. `content` only grows the window (`applyContentResize`); `layout` sets the exact size (`applyLayoutResize`). A collapsed window keeps its header strip. */
  resizeToRequest(windowId: string, requested: Size, mode: 'content' | 'layout' = 'layout', minimumWidth?: number): boolean {
    const record = this.windows.get(windowId);
    if (!record || record.browserWindow.isDestroyed() || record.collapsed) return false;
    if (!Number.isFinite(requested.width) || !Number.isFinite(requested.height)) return false;
    if (requested.width <= 0 || requested.height <= 0) return false;
    const win = record.browserWindow;
    // The result widget's sidebar sets the window's minimum width, with Swift's 300-point minimum height.
    if (minimumWidth !== undefined && minimumWidth > 0) win.setMinimumSize(Math.round(minimumWidth), 300);
    const current = win.getBounds();
    const workArea = screen.getDisplayMatching(current).workArea;
    const [minWidth, minHeight] = win.getMinimumSize();
    const minSize = { width: minWidth, height: minHeight };
    const target =
      mode === 'content'
        ? computeContentResizeBounds(current, requested, minSize, workArea)
        : computeLayoutResizeBounds(current, requested, minSize, workArea, BOTTOM_RIGHT_WINDOW_KINDS.has(record.spec.id) ? 'bottomRight' : 'topLeft');
    win.setBounds(target, process.platform === 'darwin');
    return true;
  }

  /** Port of `AgentTaskCaptureInputWindowController.resizeWindow(to:)`: the request is a 100%-text size, floored at the mode's size and kept 20 points inside the screen, growing from the top edge. */
  resizeCaptureWindow(windowId: string, requested: Size, isTextEntryMode: boolean, userExpandedSize: Size | null = null): boolean {
    const record = this.windows.get(windowId);
    if (!record || record.browserWindow.isDestroyed()) return false;
    const win = record.browserWindow;
    win.setResizable(isTextEntryMode);
    if (record.collapsed) return false;
    const minSize = this.captureModeSize(isTextEntryMode);
    win.setMinimumSize(minSize.width, minSize.height);
    const scale = Math.max(1, this.options.getTextScale());
    const current = win.getBounds();
    const workArea = screen.getDisplayMatching(current).workArea;
    const margin = CAPTURE_SCREEN_MARGIN;
    // `sizeFloor`: a size dragged in text entry holds there and is not applied to voice entry.
    const floor = isTextEntryMode && userExpandedSize
      ? { width: Math.max(minSize.width, userExpandedSize.width), height: Math.max(minSize.height, userExpandedSize.height) }
      : minSize;
    const width = Math.min(Math.max(Math.round(requested.width * scale), floor.width), Math.max(minSize.width, workArea.width - margin * 2));
    const height = Math.min(Math.max(Math.round(requested.height * scale), floor.height), Math.max(minSize.height, workArea.height - margin * 2));
    let x = current.x;
    if (current.x + width > workArea.x + workArea.width - margin) {
      x = current.x + current.width - width;
    }
    x = Math.max(workArea.x + margin, Math.min(x, workArea.x + workArea.width - margin - width));
    const y = Math.max(workArea.y + margin, Math.min(current.y, workArea.y + workArea.height - margin - height));
    win.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }, process.platform === 'darwin');
    return true;
  }

  browserWindowFor(windowId: string): BrowserWindow | null {
    const record = this.windows.get(windowId);
    return record && !record.browserWindow.isDestroyed() ? record.browserWindow : null;
  }

  /** Screen position of a rectangle given in the page's coordinates. */
  pageRectToScreen(windowId: string, rect: Rect): Rect | null {
    const record = this.windows.get(windowId);
    if (!record || record.browserWindow.isDestroyed()) return null;
    const content = record.browserWindow.getContentBounds();
    return { x: content.x + rect.x, y: content.y + rect.y, width: rect.width, height: rect.height };
  }

  applyVerb(windowId: string, verb: WindowVerb): boolean {
    const record = this.windows.get(windowId);
    if (!record || record.browserWindow.isDestroyed()) return false;
    const win = record.browserWindow;

    switch (verb) {
      case 'show': {
        // L4 Linux GNOME fix: always restore before showing a minimized window.
        if (win.isMinimized()) {
          win.restore();
        }
        if (record.spec.nonActivating || record.spec.showWithoutActivating) {
          win.showInactive();
        } else {
          win.show();
          win.focus();
        }
        this.emitVisibility(record, true);
        return true;
      }
      case 'hide': {
        win.hide();
        this.emitVisibility(record, false);
        return true;
      }
      case 'collapse':
        return record.collapsed ? true : this.setCollapsed(windowId, true);
      case 'expand':
        return record.collapsed ? this.setCollapsed(windowId, false) : true;
      case 'close': {
        win.close();
        return true;
      }
    }
  }

  /** Opens the Settings tab (and sub-tab) a request named, if it named one. */
  private navigateSettingsWindow(windowId: string, query?: Record<string, string>): void {
    if (!query?.tab) return;
    this.callWindowGlobal(windowId, 'window.basilSettingsShell.navigate', [
      { tabId: query.tab, ...(query.subTab ? { subTabId: query.subTab } : {}) },
    ]);
  }

  /** Marks `windowId`'s page as initialized and delivers the calls queued by `callWhenReady`, in order. */
  markRendererReady(windowId: string): void {
    const state = this.readyState.get(windowId) ?? { ready: false, queue: [] };
    state.ready = true;
    const queued = state.queue.splice(0);
    this.readyState.set(windowId, state);
    for (const [globalPath, args] of queued) this.callWindowGlobal(windowId, globalPath, args);
    this.reveals.rendererReady(windowId);
  }

  /** Every page message passes here, so drawn-in pages whose host owns their bridge are revealed by their first message, and board pages by `basilBoardThemeApplied`. */
  notePageMessage(windowId: string, handlerName: unknown, action: string | null): void {
    if (typeof handlerName !== 'string' || handlerName.endsWith('Log')) return;
    if (action === 'basilBoardThemeApplied') this.reveals.themeApplied(windowId);
    else this.reveals.rendererReady(windowId);
  }

  /** Calls the page global now if the page has finished its init handshake, and otherwise queues the call until it has. A reload starts queuing again. */
  callWhenReady(windowId: string, globalPath: string, args: unknown[]): void {
    if (!this.webContentsFor(windowId)) return;
    const state = this.readyState.get(windowId) ?? { ready: false, queue: [] };
    this.readyState.set(windowId, state);
    if (state.ready) {
      this.callWindowGlobal(windowId, globalPath, args);
    } else {
      state.queue.push([globalPath, args]);
    }
  }

  private markRendererLoading(windowId: string): void {
    const state = this.readyState.get(windowId);
    if (state) state.ready = false;
  }

  /** Called with the window or embedded view id each time its page finishes loading, as `webView(_:didFinish:)` fires in Swift. */
  onPageLoaded(listener: (windowId: string) => void): () => void {
    this.pageLoadedListeners.add(listener);
    return () => this.pageLoadedListeners.delete(listener);
  }

  private notifyPageLoaded(windowId: string): void {
    for (const listener of this.pageLoadedListeners) listener(windowId);
  }

  /** Like `callWindowGlobal`, but resolves true only when the page defined the function and it ran. */
  async callWindowGlobalChecked(windowId: string, globalPath: string, args: unknown[]): Promise<boolean> {
    if (!SAFE_WINDOW_GLOBAL_RE.test(globalPath)) return false;
    const contents = this.webContentsFor(windowId);
    if (!contents) return false;
    const script = `(() => {
      let obj = window;
      const segs = ${JSON.stringify(globalPath.split('.').slice(1))};
      for (let i = 0; i < segs.length - 1; i++) obj = obj && obj[segs[i]];
      const fn = obj && obj[segs[segs.length - 1]];
      if (typeof fn !== 'function') return false;
      fn.apply(obj, ${JSON.stringify(args)});
      return true;
    })();`;
    try {
      return (await contents.executeJavaScript(script, true)) === true;
    } catch {
      return false;
    }
  }

  /** Runs a host-built script in the window's page with a user gesture, for page APIs that need one. */
  runWindowScript(windowId: string, script: string): void {
    void this.webContentsFor(windowId)?.executeJavaScript(script, true).catch(() => undefined);
  }

  callWindowGlobal(windowId: string, globalPath: string, args: unknown[]): void {
    if (!SAFE_WINDOW_GLOBAL_RE.test(globalPath)) return;
    const contents = this.webContentsFor(windowId);
    if (!contents) return;
    const segments = globalPath.split('.').slice(1);
    const serializedSegments = JSON.stringify(segments);
    const serializedArgs = JSON.stringify(args);
    const script = `(() => {
      let obj = window;
      const segs = ${serializedSegments};
      for (let i = 0; i < segs.length - 1; i++) {
        obj = obj && obj[segs[i]];
      }
      const fn = obj && obj[segs[segs.length - 1]];
      if (typeof fn === 'function') fn.apply(obj, ${serializedArgs});
    })();`;
    void contents.executeJavaScript(script, true).catch(() => {
      // Renderer may be navigating or closing
    });
  }

  broadcastHostDispatch(fn: string, args: unknown[]): void {
    for (const record of this.windows.values()) {
      if (!record.browserWindow.isDestroyed()) {
        record.browserWindow.webContents.send('basil:host-dispatch', { fn, args });
      }
    }
  }

  sendHostDispatchToWindow(windowId: string, fn: string, args: unknown[]): void {
    const record = this.windows.get(windowId);
    if (record && !record.browserWindow.isDestroyed()) {
      record.browserWindow.webContents.send('basil:host-dispatch', { fn, args });
    }
  }

  private emitVisibility(record: ManagedWindowRecord, visible: boolean): void {
    if (record.browserWindow.isDestroyed()) return;
    if (record.lastReportedVisible === visible) return;
    record.lastReportedVisible = visible;
    const blueprintReveal = record.spec.blueprintReveal && (this.options.getBlueprintReveal?.() ?? false);
    traceWindow(record.windowId, 'visibility reported', `visible=${visible} blueprintReveal=${blueprintReveal}`);
    record.browserWindow.webContents.send('basil:window-visibility', { visible, blueprintReveal });
    this.notifyWindowsChanged();
  }

  /** Called after a window opens, closes, or changes visibility. Returns an unsubscribe function. */
  onWindowsChanged(listener: () => void): () => void {
    this.windowsChangedListeners.add(listener);
    return () => this.windowsChangedListeners.delete(listener);
  }

  private notifyWindowsChanged(): void {
    for (const listener of this.windowsChangedListeners) listener();
  }

  /** Called with the id of every window or embedded view whose page goes away for good. Returns an unsubscribe function. */
  onPresentationClosed(listener: (windowId: string) => void): () => void {
    this.presentationClosedListeners.add(listener);
    return () => this.presentationClosedListeners.delete(listener);
  }

  private notifyPresentationClosed(windowId: string): void {
    for (const listener of this.presentationClosedListeners) listener(windowId);
  }

  private glideBounds(record: ManagedWindowRecord, target: Rect, durationMs: number): void {
    this.glides.glide(record.windowId, record.browserWindow, target, durationMs);
  }
}
