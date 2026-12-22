import { screen } from 'electron';
import type { WindowManager } from '../windows/windowManager';
import { analysisExportMarkdown } from './meetingClipboard';

type JsonRecord = Record<string, unknown>;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** `LiveTranscriptionLayoutPolicy`. */
const FULL_LAYOUT_ROOT_WIDTH = 820;
const COLLAPSED_SIDEBAR_ROOT_WIDTH = 474;
const EXPANDED_ROOT_MINIMUM_HEIGHT = 600;
const OUTER_INSET = 3;
const EXTERNAL_URL_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

/** `LiveTranscriptionLayoutPolicy.panelMinimumSize`. */
export function notetakerMinimumSize(sidebarCollapsed: boolean, companionExtent = 0): { width: number; height: number } {
  return {
    width: (sidebarCollapsed ? COLLAPSED_SIDEBAR_ROOT_WIDTH : FULL_LAYOUT_ROOT_WIDTH) + OUTER_INSET * 2 + Math.max(companionExtent, 0),
    height: EXPANDED_ROOT_MINIMUM_HEIGHT + OUTER_INSET * 2,
  };
}

/** `LiveTranscriptionLayoutPolicy.companionResizedFrame`: only the right edge moves; growth slides the window left at the screen edge and is capped at the visible width, and shrinking never passes `minimumWidth`. */
export function companionResizedFrame(frame: Rect, delta: number, visible: Rect, minimumWidth: number): { frame: Rect; achievedDelta: number } {
  const target = { ...frame };
  if (delta >= 0) {
    target.width = Math.min(frame.width + delta, Math.max(visible.width, frame.width));
    if (target.x + target.width > visible.x + visible.width) target.x = Math.max(visible.x, visible.x + visible.width - target.width);
  } else {
    target.width = Math.max(frame.width + delta, Math.min(minimumWidth, frame.width));
  }
  return { frame: target, achievedDelta: target.width - frame.width };
}

/** `openExternalUrl`: only web and mail links leave the app. */
export function isAllowedExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    return EXTERNAL_URL_SCHEMES.has(new URL(raw).protocol);
  } catch {
    return false;
  }
}

export interface MeetingChromeDeps {
  openExternalUrl(url: string): void;
  /** `NSOpenPanel` for files and folders; resolves the chosen paths, or none when canceled. */
  pickPaths(windowId: string, options: { prompt: string; message: string }): Promise<string[]>;
  /** `NSSavePanel` for a Markdown file; resolves the chosen path, or null when canceled. */
  pickSavePath(windowId: string, filenameSuggestion: string): Promise<string | null>;
  writeTextFile(filePath: string, text: string): Promise<void>;
  openDetachedAgentTaskWindow(rootTaskId: string): void;
  openDetachedConversation(conversationId: string): void;
  openOrigin(originType: string, originId: string): void;
}

export interface MeetingChromeSessionView {
  isSidebarCollapsed(): boolean;
  currentAnalysisResult(): JsonRecord | null;
}

/**
 * The meeting windows' host-only intents, as `MeetingAssistantWebView+IncomingBridge` and the window controllers answer them without the coordinator: the Companion column's window growth and the sidebar's minimum size, the folder picker, links, graph targets, and the analysis export.
 */
export class MeetingWindowChrome {
  private readonly companionGrowth = new Map<string, number>();

  constructor(
    private readonly windowManager: WindowManager,
    private readonly deps: MeetingChromeDeps,
    private readonly session: MeetingChromeSessionView,
  ) {
    windowManager.onPresentationClosed((windowId) => this.companionGrowth.delete(windowId));
  }

  /** Returns true when the intent is a chrome concern of the meeting window it came from. */
  handle(windowId: string, kind: string, body: JsonRecord): boolean {
    switch (body.type) {
      case 'chromeHeight':
        // The page's `.window-move-host` header is the drag region in this host, so there is no native drag strip to size.
        return true;
      case 'setCompanionPaneExtent': {
        const width = body.width;
        if (typeof width === 'number' && Number.isFinite(width) && width >= 0 && kind === 'meetingNotetaker') this.applyCompanionPaneExtent(windowId, width);
        return true;
      }
      case 'pickCompanionFolder':
        void this.presentCompanionFolderPicker(windowId);
        return true;
      case 'openExternalUrl':
        if (isAllowedExternalUrl(body.url)) this.deps.openExternalUrl(body.url);
        return true;
      case 'openGraphTarget': {
        const { originType, originId } = body;
        if (typeof originType !== 'string' || typeof originId !== 'string' || originType === '' || originId === '') return true;
        if (originType === 'conversation') this.deps.openDetachedConversation(originId);
        else this.deps.openOrigin(originType, originId);
        return true;
      }
      case 'openDetachedAgentTaskWindow':
        if (typeof body.rootTaskId === 'string' && body.rootTaskId !== '') this.deps.openDetachedAgentTaskWindow(body.rootTaskId);
        return true;
      case 'exportAnalysis':
        if (kind !== 'meetingAnalysis') return false;
        void this.exportAnalysis(windowId, body);
        return true;
      default:
        return false;
    }
  }

  /** `applySidebarMinimumSize`: the standalone Notetaker's floor follows the sidebar and the Companion growth, and an expanded sidebar widens a narrower window. */
  applyNotetakerMinimumSize(): void {
    const record = this.windowManager.getRecord('meetingNotetaker');
    if (!record || record.browserWindow.isDestroyed() || this.windowManager.isCollapsed(record.windowId)) return;
    const collapsed = this.session.isSidebarCollapsed();
    const minimum = notetakerMinimumSize(collapsed, this.companionGrowth.get(record.windowId) ?? 0);
    const win = record.browserWindow;
    win.setMinimumSize(Math.round(minimum.width), Math.round(minimum.height));
    const bounds = win.getBounds();
    if (!collapsed && bounds.width < minimum.width) win.setBounds({ ...bounds, width: Math.round(minimum.width) });
  }

  /** `applyCompanionPaneExtent`: grows or shrinks the right edge by the Companion column's width; a compact window ignores it and the next report reconciles. */
  private applyCompanionPaneExtent(windowId: string, extent: number): void {
    const record = this.windowManager.getRecord(windowId);
    if (!record || record.browserWindow.isDestroyed() || this.windowManager.isCollapsed(windowId)) return;
    const win = record.browserWindow;
    const previousGrowth = this.companionGrowth.get(windowId) ?? 0;
    const baseMinimumWidth = notetakerMinimumSize(this.session.isSidebarCollapsed()).width;
    const frame = win.getBounds();
    const visible = screen.getDisplayMatching(frame).workArea;
    const resized = companionResizedFrame(frame, extent - previousGrowth, visible, baseMinimumWidth);
    const newGrowth = Math.max(previousGrowth + resized.achievedDelta, 0);
    const target = { x: Math.round(resized.frame.x), y: Math.round(resized.frame.y), width: Math.round(resized.frame.width), height: Math.round(resized.frame.height) };
    if (target.x === frame.x && target.width === frame.width) {
      this.companionGrowth.set(windowId, newGrowth);
      this.applyNotetakerMinimumSize();
      return;
    }
    // Lower the floor before shrinking and raise it only after growing, so the floor never exceeds the frame mid-animation.
    this.companionGrowth.set(windowId, Math.min(previousGrowth, newGrowth));
    this.applyNotetakerMinimumSize();
    win.setBounds(target, process.platform === 'darwin');
    this.companionGrowth.set(windowId, newGrowth);
    this.applyNotetakerMinimumSize();
  }

  /** `presentCompanionFolderPicker`: the chosen files and folders go to the page as Companion sources. */
  private async presentCompanionFolderPicker(windowId: string): Promise<void> {
    const paths = await this.deps.pickPaths(windowId, {
      prompt: 'Use as Context',
      message: 'Choose folders or files the Companion may search during this meeting. They are only read, never changed.',
    });
    if (paths.length === 0) return;
    this.windowManager.callWindowGlobal(windowId, 'window.basilMeetingAssistant.onFilesDropped', [{ paths, source: 'picker' }]);
  }

  /** `exportAnalysis`: the page's Markdown, or the native fallback built from the current result, saved where the person chooses. */
  private async exportAnalysis(windowId: string, body: JsonRecord): Promise<void> {
    let text: string;
    let filenameSuggestion: string;
    if (typeof body.text === 'string') {
      text = body.text;
      filenameSuggestion = typeof body.filenameSuggestion === 'string' ? body.filenameSuggestion : 'meeting-analysis.md';
    } else {
      const result = this.session.currentAnalysisResult();
      if (!result) return;
      text = analysisExportMarkdown(result);
      filenameSuggestion = `${typeof result.meetingName === 'string' ? result.meetingName : 'meeting'}-analysis.md`;
    }
    const filePath = await this.deps.pickSavePath(windowId, filenameSuggestion);
    if (!filePath) return;
    try {
      await this.deps.writeTextFile(filePath, text);
    } catch (err) {
      console.error(`[BasilDesktop] Failed to export meeting analysis to ${filePath}:`, err instanceof Error ? err.message : String(err));
    }
  }
}
