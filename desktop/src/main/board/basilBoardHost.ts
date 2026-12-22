import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { WindowManager } from '../windows/windowManager';
import { BoardVoiceCapture, type BoardVoiceCaptureDeps } from './boardVoiceCapture';

/** `DetachedBasilBoardTabWindowManager.boardWindowTabIds`, with the window kind each one opens. */
export const BOARD_WINDOW_TAB_KINDS: Readonly<Record<string, string>> = { todos: 'boardTodos', pensieve: 'boardPensieve' };

/** Every window that runs the Board page and so answers to `basilBoardBridge`. */
export const BOARD_PAGE_KINDS: ReadonlySet<string> = new Set(['basilBoard', 'boardTodos', 'boardPensieve', 'conversation', 'detachedConversation']);

/** `BasilBoardFileDropTarget` and its `filesPickedCallback`. */
export const BOARD_FILE_DROP_TARGETS: Readonly<Record<string, string>> = {
  home: 'onFilesPicked',
  conversation: 'onConversationFilesPicked',
  todoWorkspace: 'onTodoWorkspaceFilesPicked',
  todoReference: 'onTodoReferenceFilesPicked',
};

const MAX_CONVERSATION_PASTED_IMAGES = 10;

export interface BoardOpenDialogOptions {
  title: string;
  files: boolean;
  directories: boolean;
  multiple: boolean;
}

export type WorkspaceDirectoryResult = { ok: true; path: string } | { ok: false; message: string };

/** `WorkspaceDirectoryCanonicalizer.canonicalize`: the resolved, symlink-followed folder, or why it cannot be a workspace. */
export function canonicalizeWorkspaceDirectory(selected: string): WorkspaceDirectoryResult {
  const standardized = path.normalize(selected);
  if (!path.isAbsolute(standardized)) return { ok: false, message: 'The selected location is not a valid absolute path.' };
  let resolved: string;
  try {
    resolved = realpathSync(standardized);
  } catch {
    return { ok: false, message: 'The selected folder no longer exists.' };
  }
  try {
    if (!statSync(resolved).isDirectory()) return { ok: false, message: 'The selected location is not a folder.' };
  } catch {
    return { ok: false, message: 'The selected folder no longer exists.' };
  }
  try {
    accessSync(resolved, constants.R_OK | constants.X_OK);
  } catch {
    return { ok: false, message: 'The selected folder is not accessible.' };
  }
  return { ok: true, path: resolved };
}

export interface BasilBoardHostDeps {
  windowManager: WindowManager;
  voice: Omit<BoardVoiceCaptureDeps, 'emit'>;
  showOpenDialog(windowId: string, options: BoardOpenDialogOptions): Promise<string[] | null>;
  writePastedImages(dataUrls: string[], filenamePrefix: string): string[];
  openConversationWindow(): void;
  showStandaloneAgentHistory(anchorFrame: { x: number; y: number; width: number; height: number } | null): void;
  showStandaloneMeeting(): void;
  openMeetingWorkspace(meetingId: string): void;
  cursorWorkArea(): { x: number; y: number; width: number; height: number };
}

/**
 * Port of the `BasilBoardWebView` messages that are not window chrome or the embedded tabs: detached tab windows, the native tab windows, file pickers, pasted images, the armed drop target, and Home and conversation voice capture.
 */
export class BasilBoardHost {
  private readonly dropTargets = new Map<string, string>();
  private readonly voice: BoardVoiceCapture;
  private lastDetachedTabs = '';
  private lastDetachedConversations = '';

  constructor(private readonly deps: BasilBoardHostDeps) {
    this.voice = new BoardVoiceCapture({ ...deps.voice, emit: (windowId, callback, payload) => this.emit(windowId, callback, payload) });
    deps.windowManager.onWindowsChanged(() => this.publishDetachedState());
    deps.windowManager.onPresentationClosed((windowId) => {
      this.dropTargets.delete(windowId);
      this.voice.windowClosed(windowId);
    });
  }

  /** `armedFileDropTarget`: the Board text box a file drop on this window attaches to, or undefined when none is armed. */
  fileDropCallback(windowId: string): string | undefined {
    const target = this.dropTargets.get(windowId);
    return target ? BOARD_FILE_DROP_TARGETS[target] : undefined;
  }

  /** A file drop landed: the armed box's callback, disarming it as `onFilesDropped` does. */
  takeFileDropCallback(windowId: string): string | undefined {
    const callback = this.fileDropCallback(windowId);
    this.dropTargets.delete(windowId);
    return callback;
  }

  /** `DetachedBasilBoardTabWindowManager.detachedTabIds`. */
  detachedTabIds(): string[] {
    return Object.entries(BOARD_WINDOW_TAB_KINDS)
      .filter(([, kind]) => this.isOpen(kind))
      .map(([tabId]) => tabId)
      .sort();
  }

  /** `DetachedConversationThreadWindowManager`'s open conversation ids. */
  detachedConversationIds(): string[] {
    const ids = new Set<string>();
    for (const windowId of this.deps.windowManager.listOpenWindowIds()) {
      const record = this.deps.windowManager.getRecord(windowId);
      const conversationId = record?.pendingQuery?.conversationId;
      if (record?.spec.id === 'detachedConversation' && conversationId && !record.browserWindow.isDestroyed()) ids.add(conversationId);
    }
    return [...ids].sort();
  }

  /** The Board page initialized: send the detached tabs and conversations, as `sendInit` does right after `onInit`. */
  boardDidInit(windowId: string): void {
    this.emit(windowId, 'onDetachedBoardTabsChanged', { detachedTabIds: this.detachedTabIds() });
    this.emit(windowId, 'onDetachedConversationsChanged', { conversationIds: this.detachedConversationIds() });
  }

  /** `DetachedBasilBoardTabWindowManager.openOrFocus(tabId:originType:originId:)`. */
  openOrFocusDetachedTab(tabId: string, origin?: { originType: string; originId: string }): boolean {
    const kind = BOARD_WINDOW_TAB_KINDS[tabId];
    if (!kind) {
      // eslint-disable-next-line no-console
      console.error(`[BasilBoard] Rejected unregistered Board-window tabId: ${tabId}`);
      return false;
    }
    const existed = this.isOpen(kind);
    const record = this.deps.windowManager.openOrFocus(kind, { detachedTabId: tabId });
    if (!existed) this.centerOnCursorScreen(record.browserWindow);
    if (origin) {
      this.deps.windowManager.callWhenReady(record.windowId, 'window.basilBoardBridge.onNavigateToAgentTaskOrigin', [origin]);
    }
    return true;
  }

  /** Returns true when the Board message belongs to this host. */
  handleIntent(windowId: string, body: Record<string, unknown>): boolean {
    const str = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : '');
    switch (body.type) {
      case 'detachBasilBoardTab':
      case 'bringBasilBoardTabToFront':
        if (BOARD_WINDOW_TAB_KINDS[str('tabId')]) this.openOrFocusDetachedTab(str('tabId'));
        // eslint-disable-next-line no-console
        else console.error(`[BasilBoard] Rejected ${String(body.type)} for unrecognized tabId`);
        return true;
      case 'openNativeBasilBoardTabWindow':
        this.openNativeTabWindow(windowId, str('tabId'));
        return true;
      case 'openMeetingWorkspace':
        if (str('meetingId')) this.deps.openMeetingWorkspace(str('meetingId'));
        return true;
      case 'pickHomeFiles':
        void this.pick(windowId, 'onFilesPicked', { title: 'Attach Files or Folders', files: true, directories: true, multiple: true });
        return true;
      case 'pickConversationFiles':
        void this.pick(windowId, 'onConversationFilesPicked', { title: 'Attach Files', files: true, directories: false, multiple: true });
        return true;
      case 'pickTodoWorkspaceFiles':
        void this.pick(windowId, 'onTodoWorkspaceFilesPicked', { title: 'Attach Files or Folders', files: true, directories: true, multiple: true });
        return true;
      case 'pickTodoReferenceFiles':
        void this.pick(windowId, 'onTodoReferenceFilesPicked', { title: 'Attach Files or Folders to To-Do', files: true, directories: true, multiple: true });
        return true;
      case 'pickWorkspaceDirectory':
        if (str('requestId').trim()) void this.pickWorkspaceDirectory(windowId, str('requestId'));
        return true;
      case 'setBoardFileDropTarget': {
        const target = str('target');
        if (BOARD_FILE_DROP_TARGETS[target]) this.dropTargets.set(windowId, target);
        else this.dropTargets.delete(windowId);
        return true;
      }
      case 'saveConversationPastedImages':
        this.saveConversationPastedImages(windowId, body.dataUrls);
        return true;
      case 'savePastedImages':
        this.savePastedImages(windowId, body.target, body.dataUrls);
        return true;
      case 'startHomeVoiceCapture':
        this.voice.start(windowId, 'home');
        return true;
      case 'stopHomeVoiceCapture':
        this.voice.finish(windowId, 'home', false);
        return true;
      case 'cancelHomeVoiceCapture':
        this.voice.finish(windowId, 'home', true);
        return true;
      case 'startConversationVoiceCapture':
        this.voice.start(windowId, 'conversation');
        return true;
      case 'stopConversationVoiceCapture':
        this.voice.finish(windowId, 'conversation', false);
        return true;
      case 'cancelConversationVoiceCapture':
        this.voice.finish(windowId, 'conversation', true);
        return true;
      default:
        return false;
    }
  }

  /** `BasilBoardNativeTabWindowRegistry.productionOpeners`. */
  private openNativeTabWindow(windowId: string, tabId: string): void {
    switch (tabId) {
      case 'chats':
        this.deps.openConversationWindow();
        return;
      case 'agent_tasks': {
        const record = this.deps.windowManager.getRecord(windowId);
        const frame = record && !record.browserWindow.isDestroyed() ? record.browserWindow.getBounds() : null;
        this.deps.showStandaloneAgentHistory(frame);
        return;
      }
      case 'meetings':
        this.deps.showStandaloneMeeting();
        return;
      default:
        // eslint-disable-next-line no-console
        console.error(`[BasilBoard] Rejected unregistered native tabId: ${tabId}`);
    }
  }

  private async pick(windowId: string, callback: string, options: BoardOpenDialogOptions): Promise<void> {
    const paths = await this.deps.showOpenDialog(windowId, options);
    if (paths && paths.length > 0) this.emit(windowId, callback, { paths });
  }

  private async pickWorkspaceDirectory(windowId: string, requestId: string): Promise<void> {
    const paths = await this.deps.showOpenDialog(windowId, { title: 'Choose Workspace Folder', files: false, directories: true, multiple: false });
    const selected = paths?.[0];
    if (!selected) {
      this.emit(windowId, 'onWorkspaceDirectoryPicked', { requestId, status: 'canceled' });
      return;
    }
    const result = canonicalizeWorkspaceDirectory(selected);
    this.emit(
      windowId,
      'onWorkspaceDirectoryPicked',
      result.ok ? { requestId, status: 'selected', path: result.path } : { requestId, status: 'error', message: result.message },
    );
  }

  /** `saveConversationPastedImages`: the conversation reports failures on its own attachment error line. */
  private saveConversationPastedImages(windowId: string, rawDataUrls: unknown): void {
    const dataUrls = Array.isArray(rawDataUrls) ? rawDataUrls.filter((value): value is string => typeof value === 'string') : [];
    if (dataUrls.length === 0 || dataUrls.length > MAX_CONVERSATION_PASTED_IMAGES) {
      this.emit(windowId, 'onConversationAttachmentError', { message: `Paste at most ${MAX_CONVERSATION_PASTED_IMAGES} images at once.` });
      return;
    }
    try {
      const paths = this.deps.writePastedImages(dataUrls, 'conversation_paste');
      this.emit(windowId, 'onConversationFilesPicked', { paths });
    } catch (error) {
      this.emit(windowId, 'onConversationAttachmentError', { message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** `savePastedImages(target:dataUrls:)`: Home and the To-Do boxes get pasted images back as ordinary attachments. */
  private savePastedImages(windowId: string, rawTarget: unknown, rawDataUrls: unknown): void {
    const target = typeof rawTarget === 'string' ? rawTarget : '';
    const callback = BOARD_FILE_DROP_TARGETS[target];
    if (!callback || target === 'conversation') {
      // eslint-disable-next-line no-console
      console.warn('[BasilBoard] Ignored pasted images without a valid target');
      return;
    }
    const dataUrls = Array.isArray(rawDataUrls) ? rawDataUrls.filter((value): value is string => typeof value === 'string') : [];
    try {
      const paths = this.deps.writePastedImages(dataUrls, 'board_paste');
      if (paths.length === 0) return;
      this.emit(windowId, callback, { paths });
    } catch (error) {
      this.emit(windowId, 'onPastedImagesFailed', { target, message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** `onDetachedTabsChanged` for the main Board and `onDetachedConversationsChanged` for every Board page, sent only when the set changed. */
  private publishDetachedState(): void {
    const tabs = this.detachedTabIds();
    const tabsKey = tabs.join('\n');
    if (tabsKey !== this.lastDetachedTabs) {
      this.lastDetachedTabs = tabsKey;
      if (this.deps.windowManager.getRecord('basilBoard')) this.emit('basilBoard', 'onDetachedBoardTabsChanged', { detachedTabIds: tabs });
    }
    const conversations = this.detachedConversationIds();
    const conversationsKey = conversations.join('\n');
    if (conversationsKey === this.lastDetachedConversations) return;
    this.lastDetachedConversations = conversationsKey;
    for (const windowId of this.deps.windowManager.listOpenWindowIds()) {
      if (BOARD_PAGE_KINDS.has(this.deps.windowManager.getWindowKind(windowId) ?? '')) {
        this.emit(windowId, 'onDetachedConversationsChanged', { conversationIds: conversations });
      }
    }
  }

  private isOpen(kind: string): boolean {
    const record = this.deps.windowManager.getRecord(kind);
    return Boolean(record && !record.browserWindow.isDestroyed());
  }

  /** `BasilBoardWindowController.screenFrame(forDetachedTabId:)`: a detached tab opens centered on the screen under the pointer, where Detach was just clicked. */
  private centerOnCursorScreen(win: { getSize(): number[]; setBounds(bounds: { x: number; y: number; width: number; height: number }): void }): void {
    const area = this.deps.cursorWorkArea();
    const [width, height] = win.getSize();
    win.setBounds({
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      width,
      height,
    });
  }

  private emit(windowId: string, callback: string, payload: Record<string, unknown>): void {
    this.deps.windowManager.callWindowGlobal(windowId, `window.basilBoardBridge.${callback}`, [payload]);
  }
}
