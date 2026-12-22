import { screen } from 'electron';
import type { BackendApiClient } from '../backend/backendApiClient';
import type { BasilThemePayload } from '../appearance/themeCoordinator';
import type { WindowManager } from '../windows/windowManager';
import type { Frame } from './assistantSessionLogic';
import type { RehydratedAssistantSession } from './assistantSessionWindow';

const WINDOW_KIND = 'assistantOutputHistory';
const EVENT_GLOBAL = 'window.basilAssistantOutputHistory.onEvent';
const INTER_PANEL_GAP = 12;

export interface AssistantOutputHistoryDeps {
  windowManager: WindowManager;
  api: BackendApiClient;
  getTheme: () => BasilThemePayload;
  copyOutput: (text: string, rich: boolean) => Promise<void>;
  openExternal: (url: string) => void;
  showRehydrated: (resume: RehydratedAssistantSession) => void;
}

/** `positionedOrigin(for:anchorFrame:)`: beside the Dill widget, left of it with tops aligned, or centered on the screen. */
export function historyWindowOrigin(size: { width: number; height: number }, anchor: Frame | null, workArea: Frame): { x: number; y: number } {
  if (anchor) return { x: Math.round(anchor.x - INTER_PANEL_GAP - size.width), y: Math.round(anchor.y) };
  return { x: Math.round(workArea.x + (workArea.width - size.width) / 2), y: Math.round(workArea.y + (workArea.height - size.height) / 2) };
}

/** `AssistantSessionRehydrateResponse`, or null when the response is missing a required field. */
export function parseRehydrateResponse(raw: unknown): Omit<RehydratedAssistantSession, 'input'> | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.session_id !== 'string' || typeof record.output_text !== 'string') return null;
  if (typeof record.assistant_output_id !== 'number' || typeof record.refinement_count !== 'number') return null;
  return {
    sessionId: record.session_id,
    outputText: record.output_text,
    userRequest: typeof record.user_request === 'string' ? record.user_request : null,
    contextText: typeof record.context_text === 'string' ? record.context_text : null,
  };
}

function isWebUrl(raw: string): boolean {
  try {
    const { protocol } = new URL(raw);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/** Port of `AssistantOutputHistoryWindowController` and its web view's bridge. */
export class AssistantOutputHistoryHost {
  private anchoredToWidget = false;

  constructor(private readonly deps: AssistantOutputHistoryDeps) {}

  /** `show(anchorFrame:)`: an open window comes forward where it is; a new one opens beside the widget or centered. */
  show(anchor: Frame | null): void {
    const existing = this.deps.windowManager.getRecord(WINDOW_KIND);
    if (existing && !existing.browserWindow.isDestroyed()) {
      if (existing.browserWindow.isMinimized()) existing.browserWindow.restore();
      existing.browserWindow.showInactive();
      return;
    }
    this.anchoredToWidget = anchor !== null;
    const win = this.deps.windowManager.openOrFocus(WINDOW_KIND).browserWindow;
    const bounds = win.getBounds();
    const workArea = screen.getDisplayNearestPoint(anchor ?? screen.getCursorScreenPoint()).workArea;
    win.setPosition(...Object.values(historyWindowOrigin(bounds, anchor, workArea)) as [number, number]);
  }

  /** `AssistantOutputHistoryDidUpdate`. */
  refresh(): void {
    if (this.isOpen()) this.deps.windowManager.callWindowGlobal(WINDOW_KIND, EVENT_GLOBAL, [{ type: 'historyUpdated' }]);
  }

  refreshAppearance(): void {
    if (this.isOpen()) this.deps.windowManager.callWindowGlobal(WINDOW_KIND, EVENT_GLOBAL, [{ ...this.deps.getTheme(), type: 'themeChanged' }]);
  }

  /** `historyWidgetReady`. */
  handlePageReady(windowId: string): void {
    this.deps.windowManager.callWindowGlobal(windowId, EVENT_GLOBAL, [
      { type: 'init', baseUrl: this.deps.api.getBaseUrl(), anchoredToWidget: this.anchoredToWidget, theme: this.deps.getTheme() },
    ]);
  }

  handleIntent(windowId: string, body: Record<string, unknown>): boolean {
    const content = typeof body.content === 'string' ? body.content : null;
    switch (body.type) {
      case 'refineFromHistory': {
        const id = typeof body.assistantOutputId === 'number' ? body.assistantOutputId : Number(body.assistantOutputId);
        if (!Number.isInteger(id)) return true;
        void this.resumeRefinement(windowId, id, body.input === 'typed' ? 'typed' : 'voice');
        return true;
      }
      case 'copyHistoryMarkdown':
        if (content !== null) void this.deps.copyOutput(content, false);
        return true;
      case 'copyHistoryRichText':
        if (content !== null) void this.deps.copyOutput(content, true);
        return true;
      case 'openHistoryExternalUrl': {
        const url = typeof body.url === 'string' ? body.url : '';
        if (isWebUrl(url)) this.deps.openExternal(url);
        return true;
      }
      default:
        return false;
    }
  }

  /** `resumeRefinement(id:outputType:input:)` for an `assistant_session` row: reopen it in the widget, or tell the page it failed. */
  private async resumeRefinement(windowId: string, assistantOutputId: number, input: 'typed' | 'voice'): Promise<void> {
    let resume: Omit<RehydratedAssistantSession, 'input'> | null = null;
    try {
      resume = parseRehydrateResponse(await this.deps.api.postJson<unknown>(`/assistant-sessions/rehydrate-from-history/${assistantOutputId}`, {}));
    } catch {
      resume = null;
    }
    if (!resume) {
      this.deps.windowManager.callWindowGlobal(windowId, EVENT_GLOBAL, [{ type: 'historyActionError', message: 'Failed to resume output' }]);
      return;
    }
    this.deps.showRehydrated({ ...resume, input });
  }

  private isOpen(): boolean {
    const record = this.deps.windowManager.getRecord(WINDOW_KIND);
    return Boolean(record && !record.browserWindow.isDestroyed());
  }
}
