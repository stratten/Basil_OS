import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dialog, nativeImage, screen, type BrowserWindow } from 'electron';
import type { BackendApiClient } from '../backend/backendApiClient';
import type { ConnectionTokenEntryCoordinator } from '../auth/connectionTokenEntry';
import type { HostWidgetState } from '../backend/hostWebSocket';
import {
  DETACHED_AGENT_TASK_WINDOW_SIZE,
  detachedAgentTaskWindowFrame,
  type PlacementRect,
} from './detachedAgentTaskPlacement';
import type { WindowManager } from '../windows/windowManager';
import {
  STANDALONE_RESULT_INITIAL_SIZE,
  STANDALONE_RESULT_MINIMUM_SIZE,
  resultWindowFrame,
  type PlacementFrame,
  type ResultWindowPlacement,
} from '../agentTaskCapture/resultWindowPlacement';
import { recordValidationRunFocus } from './agentTaskValidation';
import { RISK_CONFIRMATION_HEADER, riskConfirmationPrompt } from './executionApprovalRisk';

const AGENT_TASK_WINDOW_KINDS = new Set(['agentTaskResult', 'detachedAgentTaskResult']);
const AUTO_APPROVE_FAILURE_MESSAGE = 'Auto-approve could not be changed.';
const INDEPENDENCE_FAILURE_MESSAGE = 'The independence setting could not be changed.';
const INDEPENDENCE_LEVELS: ReadonlySet<string> = new Set(['careful', 'balanced', 'independent']);
const MAX_PASTED_IMAGES = 10;
const MAX_PASTED_IMAGE_BYTES = 20 * 1024 * 1024;

export interface AgentTaskHostDeps {
  api: BackendApiClient;
  windowManager: WindowManager;
  /** Selects an origin on the Basil Home board, as `StatusBarWindowCoordinator.openBasilBoard*Origin*` does. */
  navigateBoardToOrigin: (originType: string, originId: string) => void;
  openMeetingWorkspace: (meetingId: string) => void;
  openConversation: (conversationId: string) => void;
  /** The validation session's root; null outside one, so run-focus evidence is never written. */
  validationSessionRoot?: () => string | null;
}

/** What the focused sidebar row last reported through `agentStatusChanged`; the Paprika hotkey reads it to choose a follow-up over a new capture. */
export interface FocusedAgentStatus {
  agentTaskId: string | null;
  isProcessing: boolean;
  hasResult: boolean;
  isTerminal: boolean;
  supportsFollowUp: boolean;
}

/** Thrown inside `writePastedImageDataUrls` with the message Swift's `PasteImageError` shows. */
class PasteImageError extends Error {}

/** Port of `ConversationPastedImageAttachmentWriter.writePastedImageDataURLs`: validates every image before writing any, then writes PNGs to `<tmp>/Basil/conversation-paste`. */
export function writePastedImageDataUrls(dataUrls: string[], filenamePrefix: string, now = new Date(), directory?: string): string[] {
  if (dataUrls.length === 0) return [];
  if (dataUrls.length > MAX_PASTED_IMAGES) throw new PasteImageError(`Paste at most ${MAX_PASTED_IMAGES} images at once.`);
  const images = dataUrls.map((dataUrl) => {
    const comma = dataUrl.indexOf(',');
    if (comma < 0 || !dataUrl.slice(0, comma).includes(';base64')) throw new PasteImageError('The pasted image data is invalid.');
    const decoded = Buffer.from(dataUrl.slice(comma + 1), 'base64');
    if (decoded.length === 0) throw new PasteImageError('The pasted image data is invalid.');
    if (decoded.length > MAX_PASTED_IMAGE_BYTES) throw new PasteImageError('Each pasted image must be 20 MiB or smaller.');
    const image = nativeImage.createFromBuffer(decoded);
    if (image.isEmpty()) throw new PasteImageError('The pasted image data is invalid.');
    const png = image.toPNG();
    if (png.length === 0) throw new PasteImageError('The pasted image could not be converted to PNG data.');
    return png;
  });
  const outputDirectory = directory ?? path.join(os.tmpdir(), 'Basil', 'conversation-paste');
  mkdirSync(outputDirectory, { recursive: true });
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  const timestamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}_${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}_${pad(now.getUTCMilliseconds(), 3)}`;
  return images.map((png, index) => {
    const filePath = path.join(outputDirectory, `${filenamePrefix}_${timestamp}_${index + 1}.png`);
    writeFileSync(filePath, png);
    return filePath;
  });
}

/** The route that reads and sets one task chain's independence level; the id is one path segment. */
export function taskIndependenceEndpoint(rootTaskId: string): string | null {
  const trimmed = rootTaskId.trim();
  return trimmed ? `/api/v1/agent-tasks/independence/${encodeURIComponent(trimmed)}` : null;
}

/** Same encoding as `APIClient.taskAutoApproveEndpoint`: the id is one path segment. */
export function taskAutoApproveEndpoint(rootTaskId: string): string | null {
  const trimmed = rootTaskId.trim();
  return trimmed ? `/api/v1/agent-tasks/auto-approve/${encodeURIComponent(trimmed)}` : null;
}

export { riskConfirmationPrompt };

/** `AgentTaskResultPresentationRouter.installNewAgent`'s arguments. */
export interface NewAgentRequest {
  agentTaskId: string;
  initialAgentTask?: string | null;
  anchorFrame?: PlacementFrame;
  placement?: ResultWindowPlacement;
  initialReferencePaths?: string[];
}

interface StandaloneInit {
  sidebarExpanded: boolean;
  initialAgentTaskId: string | null;
  initiallyProcessing: boolean;
  initialAgentTask?: string | null;
  initialReferencePaths?: string[];
}

/** `showStandaloneHistory` and `showExistingAgentTask`: left of an anchor, else the top right of the originating window's screen, else the top right leaving room for the capture widget. */
function historyPlacement(anchorFrame?: PlacementFrame, originatingWindowFrame?: PlacementFrame): ResultWindowPlacement {
  if (anchorFrame) return { kind: 'anchoredLeftOfFrame', frame: anchorFrame };
  if (originatingWindowFrame) return { kind: 'topRightScreenContainingFrame', frame: originatingWindowFrame };
  return { kind: 'topRightLeavingCaptureSpace' };
}

/** `sendRegisterAndSelectAgent` for a new task. */
export function registerPayload(agentTaskId: string, referencePaths: string[]): Record<string, unknown> {
  return { agentTaskId, ...(referencePaths.length > 0 ? { referencePaths } : {}) };
}

/**
 * Host side of the Paprika result windows: `DetachedAgentTaskWindowManager`, `AgentTaskOriginNavigator`, and the `AgentTaskResultWebView` intents that need the host (pickers, pasted images, cancellation, auto-approve, focus status).
 */
export class AgentTaskHost {
  private readonly detachedWindowByRoot = new Map<string, string>();
  private readonly pendingAutoApproveConfirmations = new Map<string, (allow: boolean) => void>();
  private focusedStatus: FocusedAgentStatus | null = null;
  private connectionTokens: ConnectionTokenEntryCoordinator | null = null;
  private standaloneInit: Required<StandaloneInit> | null = null;
  private readonly detachedRootsListeners = new Set<(rootTaskIds: string[]) => void>();

  constructor(private readonly deps: AgentTaskHostDeps) {
    deps.windowManager.onWindowsChanged(() => this.pruneClosedDetachedWindows());
  }

  get detachedRootTaskIds(): string[] {
    return [...this.detachedWindowByRoot.keys()];
  }

  getFocusedStatus(): FocusedAgentStatus | null {
    return this.focusedStatus;
  }

  setConnectionTokens(coordinator: ConnectionTokenEntryCoordinator): void {
    this.connectionTokens = coordinator;
  }

  /** `getWidgetState()`: only a visible result surface with a focused task contributes; a completed follow-up-eligible task offers its id as the follow-up root. */
  widgetState(canAcceptAgentTask: boolean): HostWidgetState {
    const idle = { canAcceptAgentTask, isProcessing: false, hasCompletedResult: false, rootTaskId: null };
    const wm = this.deps.windowManager;
    const presenterVisible =
      wm.listOpenWindowIds().some((id) => {
        const record = wm.getRecord(id);
        return Boolean(record && AGENT_TASK_WINDOW_KINDS.has(record.spec.id) && !record.browserWindow.isDestroyed() && record.browserWindow.isVisible());
      }) || wm.listEmbeddedViewIds().some((id) => wm.getWindowKind(id) === 'agentTaskResult');
    const focused = this.focusedStatus;
    if (!presenterVisible || !focused?.agentTaskId) return idle;
    const hasCompletedResult = focused.hasResult && !focused.isProcessing && focused.supportsFollowUp;
    return { canAcceptAgentTask, isProcessing: focused.isProcessing, hasCompletedResult, rootTaskId: hasCompletedResult ? focused.agentTaskId : null };
  }

  onDetachedRootsChanged(listener: (rootTaskIds: string[]) => void): () => void {
    this.detachedRootsListeners.add(listener);
    return () => this.detachedRootsListeners.delete(listener);
  }

  /** The `onInit` fields a detached window adds to `AgentTaskResultWebView.sendInit`. */
  detachedRootTaskIdFor(windowId: string): string | undefined {
    for (const [rootTaskId, id] of this.detachedWindowByRoot) if (id === windowId) return rootTaskId;
    return undefined;
  }

  detachedWindowIdFor(rootTaskId: string): string | undefined {
    return this.detachedWindowByRoot.get(rootTaskId);
  }

  /** After a result page's init: Swift queues `.detachedRoots` for every shared result surface. */
  afterAgentTaskInit(windowId: string): void {
    if (this.deps.windowManager.getWindowKind(windowId) !== 'agentTaskResult') return;
    this.deps.windowManager.callWhenReady(windowId, 'window.basilAgentTask.onDetachedRootsChanged', [this.detachedRootTaskIds]);
  }

  /** Port of `DetachedAgentTaskWindowManager.open(rootTaskId:originatingWindow:)`. */
  openDetached(rootTaskId: string, originatingWindowId?: string): void {
    if (!rootTaskId) return;
    const existing = this.detachedWindowByRoot.get(rootTaskId);
    if (existing && this.deps.windowManager.getRecord(existing)) {
      this.deps.windowManager.applyVerb(existing, 'show');
      this.broadcastDetachedRoots();
      return;
    }
    const sourceWindow = this.browserWindowFor(originatingWindowId);
    const display = sourceWindow ? screen.getDisplayMatching(sourceWindow.getBounds()) : screen.getPrimaryDisplay();
    const visible: PlacementRect = display.workArea;
    const source: PlacementRect = sourceWindow?.getBounds() ?? {
      x: visible.x + visible.width / 2 - 280,
      y: visible.y + visible.height / 2 - 200,
      width: 560,
      height: 400,
    };
    const occupied = [...this.detachedWindowByRoot.values()]
      .map((id) => this.deps.windowManager.getRecord(id)?.browserWindow)
      .filter((win): win is BrowserWindow => Boolean(win && !win.isDestroyed()))
      .map((win) => win.getBounds());
    const frame = detachedAgentTaskWindowFrame(DETACHED_AGENT_TASK_WINDOW_SIZE, source, visible, occupied);
    const record = this.deps.windowManager.openOrFocus('detachedAgentTaskResult', { root_task_id: rootTaskId });
    record.browserWindow.setBounds({
      x: Math.round(frame.x),
      y: Math.round(frame.y),
      width: Math.round(frame.width),
      height: Math.round(frame.height),
    });
    this.detachedWindowByRoot.set(rootTaskId, record.windowId);
    this.broadcastDetachedRoots();
  }

  closeDetached(rootTaskId: string): void {
    const windowId = this.detachedWindowByRoot.get(rootTaskId);
    if (!windowId) return;
    setImmediate(() => this.deps.windowManager.applyVerb(windowId, 'close'));
  }

  /** Port of `AgentTaskResultPresentationRouter.showExistingAgentTask`: the Home board's embedded Paprika tab wins while it is live and the standalone window is hidden. */
  showExistingAgentTask(agentTaskId: string, options: { anchorFrame?: PlacementFrame; originatingWindowFrame?: PlacementFrame } = {}): void {
    if (!agentTaskId) return;
    const embedded = this.authoritativeEmbeddedView();
    if (embedded) {
      this.deps.windowManager.callWhenReady(embedded, 'window.basilAgentTask.showExistingAgentTask', [agentTaskId]);
      return;
    }
    this.showStandalone({
      placement: historyPlacement(options.anchorFrame, options.originatingWindowFrame),
      sidebarExpanded: false,
      initialAgentTaskId: agentTaskId,
      initiallyProcessing: false,
    });
  }

  /** Port of `AgentTaskResultPresentationRouter.installNewAgent`: registers and selects a task that is about to start, in the embedded Paprika tab while it is the live presenter, otherwise in the standalone window. */
  installNewAgent(request: NewAgentRequest): void {
    const { agentTaskId } = request;
    if (!agentTaskId) return;
    const referencePaths = request.initialReferencePaths ?? [];
    const embedded = this.authoritativeEmbeddedView();
    if (embedded) {
      this.deps.windowManager.callWhenReady(embedded, 'window.basilAgentTask.onRegisterNewAgent', [registerPayload(agentTaskId, referencePaths)]);
      return;
    }
    const placement: ResultWindowPlacement =
      request.placement ?? (request.anchorFrame ? { kind: 'anchoredLeftOfFrame', frame: request.anchorFrame } : { kind: 'topRightLeavingCaptureSpace' });
    this.showStandalone({
      placement,
      sidebarExpanded: false,
      initialAgentTaskId: agentTaskId,
      initiallyProcessing: true,
      initialAgentTask: request.initialAgentTask ?? null,
      initialReferencePaths: referencePaths,
    });
  }

  /** `AgentTaskResultWidgetController.showStandaloneHistory`: the standalone window with its history sidebar open. */
  showStandaloneHistory(options: { anchorFrame?: PlacementFrame; originatingWindowFrame?: PlacementFrame } = {}): void {
    this.showStandalone({
      placement: historyPlacement(options.anchorFrame, options.originatingWindowFrame),
      sidebarExpanded: true,
      initialAgentTaskId: null,
      initiallyProcessing: false,
    });
  }

  /** The `onInit` fields the standalone window was opened with, which a reload sends again as Swift's web view keeps them. */
  standaloneInitFields(windowId: string): Record<string, unknown> | null {
    if (windowId !== 'agentTaskResult' || !this.standaloneInit) return null;
    const init = this.standaloneInit;
    return {
      initialSidebarExpanded: init.sidebarExpanded,
      initiallyProcessing: init.initiallyProcessing,
      ...(init.initialAgentTaskId ? { initialAgentTaskId: init.initialAgentTaskId } : {}),
      ...(init.initialAgentTask !== null ? { initialAgentTask: init.initialAgentTask } : {}),
      ...(init.initialReferencePaths.length > 0 ? { initialReferencePaths: init.initialReferencePaths } : {}),
    };
  }

  /** The `AgentTaskProvisionalFailed` observers: the standalone window and the embedded Board view each forward it to their page. */
  broadcastProvisionalFailure(failure: Record<string, unknown>): void {
    const wm = this.deps.windowManager;
    for (const windowId of [...wm.listOpenWindowIds(), ...wm.listEmbeddedViewIds()]) {
      if (wm.getWindowKind(windowId) !== 'agentTaskResult') continue;
      wm.callWhenReady(windowId, 'window.basilAgentTask.onProvisionalTaskFailed', [failure]);
    }
  }

  /** `AgentTaskResultPresentationCoordinator.activePresenter == .board`: the embedded tab is live and the standalone window is not visible. */
  private authoritativeEmbeddedView(): string | null {
    const wm = this.deps.windowManager;
    const standalone = wm.getRecord('agentTaskResult');
    const standaloneVisible = Boolean(standalone && !standalone.browserWindow.isDestroyed() && standalone.browserWindow.isVisible());
    if (standaloneVisible) return null;
    // `Layout.isBoardPresenter`: a setup pane is a private surface and never takes requests meant for the Board.
    return wm.listEmbeddedViewIds().find((id) => wm.getWindowKind(id) === 'agentTaskResult' && wm.getWindowKind(id.slice(id.indexOf('@') + 1)) === 'basilBoard') ?? null;
  }

  /** `AgentTaskResultWidgetWindowBuilder.show`: a live window comes forward and takes the request; a new one opens at the placement, 444 by 400, with the collapsed-sidebar minimum. */
  private showStandalone(init: StandaloneInit & { placement: ResultWindowPlacement }): void {
    const wm = this.deps.windowManager;
    const existing = wm.getRecord('agentTaskResult');
    if (existing && !existing.browserWindow.isDestroyed()) {
      wm.applyVerb(existing.windowId, 'show');
      if (init.initialAgentTaskId) {
        if (init.initiallyProcessing) {
          wm.callWhenReady(existing.windowId, 'window.basilAgentTask.onRegisterNewAgent', [registerPayload(init.initialAgentTaskId, init.initialReferencePaths ?? [])]);
        } else {
          wm.callWhenReady(existing.windowId, 'window.basilAgentTask.showExistingAgentTask', [init.initialAgentTaskId]);
        }
      }
      return;
    }
    this.standaloneInit = {
      sidebarExpanded: init.sidebarExpanded,
      initialAgentTaskId: init.initialAgentTaskId,
      initiallyProcessing: init.initiallyProcessing,
      initialAgentTask: init.initialAgentTask ?? null,
      initialReferencePaths: init.initialReferencePaths ?? [],
    };
    const record = wm.openOrFocus('agentTaskResult');
    const frame = resultWindowFrame(STANDALONE_RESULT_INITIAL_SIZE, init.placement, {
      workAreaAt: (point) => screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).workArea,
      cursor: () => screen.getCursorScreenPoint(),
    });
    record.browserWindow.setMinimumSize(STANDALONE_RESULT_MINIMUM_SIZE.width, STANDALONE_RESULT_MINIMUM_SIZE.height);
    record.browserWindow.setBounds({ x: Math.round(frame.x), y: Math.round(frame.y), width: frame.width, height: frame.height });
  }

  /** Port of `AgentTaskOriginNavigator.open`. */
  openOrigin(originType: string, originId: string): boolean {
    if (!originId) return false;
    switch (originType) {
      case 'agent_task':
        this.showExistingAgentTask(originId);
        return true;
      case 'conversation':
        this.deps.openConversation(originId);
        return true;
      case 'todo':
      case 'todo_workspace':
        this.deps.navigateBoardToOrigin(originType, originId);
        return true;
      case 'scheduled_task': {
        const record = this.deps.windowManager.openOrFocus('agentTaskResult');
        this.deps.windowManager.callWhenReady(record.windowId, 'window.basilAgentTask.showScheduledAgentTask', [originId]);
        return true;
      }
      case 'meeting':
        this.deps.openMeetingWorkspace(originId);
        return true;
      default:
        return false;
    }
  }

  /** Handles a Paprika result page intent. Returns false for intents this host does not own. */
  handleIntent(windowId: string, body: Record<string, unknown>): boolean {
    const type = typeof body.type === 'string' ? body.type : '';
    const str = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : '');
    switch (type) {
      case 'openDetachedAgentTask':
      case 'openDetachedAgentTaskWindow':
        if (str('rootTaskId')) this.openDetached(str('rootTaskId'), this.hostWindowIdFor(windowId));
        return true;
      case 'closeDetachedAgentTask':
        if (str('rootTaskId')) this.closeDetached(str('rootTaskId'));
        return true;
      case 'validationRunFocused':
        recordValidationRunFocus(this.deps.validationSessionRoot?.() ?? null, this.detachedRootTaskIdFor(windowId), body);
        return true;
      case 'openExistingAgentTaskWidget':
      case 'showAgentTaskFromHome':
        this.showExistingAgentTask(str('agentTaskId'));
        return true;
      case 'openAgentTaskOrigin':
        if (str('originType') && str('originId')) this.openOrigin(str('originType'), str('originId'));
        return true;
      case 'pickFiles':
        void this.pickFiles(windowId);
        return true;
      case 'savePastedImages':
        this.savePastedImages(windowId, Array.isArray(body.dataUrls) ? body.dataUrls.filter((u): u is string => typeof u === 'string') : []);
        return true;
      case 'cancelRunningAgentTask':
        if (str('agentTaskId')) void this.cancelRunningAgentTask(str('agentTaskId'));
        return true;
      case 'reportAgentTaskCancellationStage':
        // eslint-disable-next-line no-console
        console.info(`[AGENT_TASK] cancellation stage=${str('stage')} task=${str('agentTaskId')}`);
        return true;
      case 'setTaskAutoApprove':
        if (str('requestId') && str('rootTaskId') && typeof body.enabled === 'boolean') {
          void this.setTaskAutoApprove(windowId, str('requestId'), str('rootTaskId'), body.enabled);
        }
        return true;
      case 'setTaskIndependence':
        if (str('requestId') && str('rootTaskId') && INDEPENDENCE_LEVELS.has(str('level'))) {
          void this.setTaskIndependence(windowId, str('requestId'), str('rootTaskId'), str('level'));
        }
        return true;
      case 'confirmTaskAutoApprove': {
        const resolve = this.pendingAutoApproveConfirmations.get(str('requestId'));
        if (resolve && typeof body.allow === 'boolean') {
          this.pendingAutoApproveConfirmations.delete(str('requestId'));
          resolve(body.allow);
        }
        return true;
      }
      case 'agentStatusChanged':
        this.focusedStatus = {
          agentTaskId: str('agentTaskId') || null,
          isProcessing: body.isProcessing === true,
          hasResult: body.hasResult === true,
          isTerminal: body.isTerminal === true,
          supportsFollowUp: body.supportsFollowUp === true,
        };
        return true;
      case 'unfocusedAgentTaskCompleted':
        void this.expandForUnfocusedCompletion(windowId);
        return true;
      case 'requestTokenConnect': {
        if (!str('requestId') || typeof body.friendlyName !== 'string') return true;
        const description = typeof body.description === 'string' ? body.description.trim() : '';
        const notify = (payload: Record<string, unknown>) => this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onTokenConnectResult', [payload]);
        if (!this.connectionTokens) {
          notify({ requestId: str('requestId'), status: 'failed', message: 'This connection request is no longer waiting.' });
          return true;
        }
        this.connectionTokens.submit(str('requestId'), body.friendlyName, description || null, str('token'), notify);
        return true;
      }
      case 'requestTokenConnectCancel':
        if (str('requestId')) {
          this.connectionTokens?.cancel(str('requestId'));
          this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onTokenConnectResult', [{ requestId: str('requestId'), status: 'canceled' }]);
        }
        return true;
      case 'widgetHeaderHeight':
        // The drag region comes from `widgetHeaderDragGeometry`.
        return true;
      default:
        return false;
    }
  }

  private hostWindowIdFor(windowId: string): string {
    const embeddedHost = windowId.includes('@') ? windowId.slice(windowId.indexOf('@') + 1) : null;
    return embeddedHost ?? windowId;
  }

  private browserWindowFor(windowId?: string): BrowserWindow | null {
    if (!windowId) return null;
    const win = this.deps.windowManager.getRecord(this.hostWindowIdFor(windowId))?.browserWindow;
    return win && !win.isDestroyed() ? win : null;
  }

  private pruneClosedDetachedWindows(): void {
    let changed = false;
    for (const [rootTaskId, windowId] of this.detachedWindowByRoot) {
      if (!this.deps.windowManager.getRecord(windowId)) {
        this.detachedWindowByRoot.delete(rootTaskId);
        changed = true;
      }
    }
    if (changed) this.broadcastDetachedRoots();
  }

  private broadcastDetachedRoots(): void {
    const ids = this.detachedRootTaskIds;
    const wm = this.deps.windowManager;
    for (const windowId of [...wm.listOpenWindowIds(), ...wm.listEmbeddedViewIds()]) {
      if (wm.getWindowKind(windowId) === 'agentTaskResult') {
        wm.callWhenReady(windowId, 'window.basilAgentTask.onDetachedRootsChanged', [ids]);
      }
    }
    for (const listener of this.detachedRootsListeners) listener(ids);
  }

  private async pickFiles(windowId: string): Promise<void> {
    const parent = this.browserWindowFor(windowId);
    const options: Electron.OpenDialogOptions = {
      title: 'Attach Files or Folders',
      properties: ['openFile', 'openDirectory', 'multiSelections'],
    };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return;
    this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onFilesPicked', [result.filePaths]);
  }

  private savePastedImages(windowId: string, dataUrls: string[]): void {
    try {
      const paths = writePastedImageDataUrls(dataUrls, 'task_paste');
      if (paths.length === 0) return;
      this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onFilesPicked', [paths]);
    } catch (error) {
      this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onPastedImagesFailed', [
        error instanceof Error ? error.message : String(error),
      ]);
    }
  }

  private async cancelRunningAgentTask(agentTaskId: string): Promise<void> {
    try {
      await this.deps.api.postJson(`/api/v1/agent-tasks/sessions/${encodeURIComponent(agentTaskId)}/cancel`, {
        reason: 'User requested cancellation',
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error(`[AGENT_TASK] REST cancellation failed for ${agentTaskId}: ${String(error)}`);
    }
  }

  /** Port of `TaskAutoApproveBridge.perform` with the page-drawn confirmation from `taskAutoApproveConfirmations`. */
  private async setTaskAutoApprove(windowId: string, requestId: string, rootTaskId: string, enabled: boolean): Promise<void> {
    const report = (status: 'applied' | 'declined' | 'failed', state: boolean, approvedWaiting = 0, message?: string) =>
      this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onTaskAutoApproveResult', [
        { requestId, rootTaskId, status, enabled: state, approvedWaiting, ...(message ? { message } : {}) },
      ]);
    const endpoint = taskAutoApproveEndpoint(rootTaskId);
    if (!endpoint) {
      report('failed', !enabled, 0, AUTO_APPROVE_FAILURE_MESSAGE);
      return;
    }
    try {
      let response = await this.deps.api.requestRaw('POST', endpoint, { enabled }, {}, 120_000);
      const prompt = riskConfirmationPrompt(response.status, response.data);
      if (prompt) {
        const allow = await new Promise<boolean>((resolve) => {
          this.pendingAutoApproveConfirmations.set(requestId, resolve);
          this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onTaskAutoApproveConfirmationRequested', [
            { requestId, title: prompt.title, message: prompt.message },
          ]);
        });
        if (!allow) {
          report('declined', !enabled);
          return;
        }
        response = await this.deps.api.requestRaw('POST', endpoint, { enabled }, { [RISK_CONFIRMATION_HEADER]: 'true' }, 120_000);
      }
      const data = response.data as { enabled?: unknown; approved_waiting?: unknown } | null;
      if (response.status >= 400 || typeof data?.enabled !== 'boolean') throw new Error(`HTTP ${response.status}`);
      const approvedWaiting = typeof data.approved_waiting === 'number' ? Math.max(0, Math.trunc(data.approved_waiting)) : 0;
      report('applied', data.enabled, approvedWaiting);
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error(`[TaskAutoApprove] Could not change a task's auto-approve switch: ${String(error)}`);
      report('failed', !enabled, 0, AUTO_APPROVE_FAILURE_MESSAGE);
    }
  }

  /** Saves a chain's independence level through the backend with the host credential, which the task window does not hold. The level only changes what the agent is told, so nothing asks the user to confirm. */
  private async setTaskIndependence(windowId: string, requestId: string, rootTaskId: string, level: string): Promise<void> {
    const report = (status: 'applied' | 'failed', message?: string, applied?: { level: string; source: string; defaultLevel: string }) =>
      this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onTaskIndependenceResult', [
        { requestId, rootTaskId, status, ...(applied ? { level: applied.level, source: applied.source, defaultLevel: applied.defaultLevel } : {}), ...(message ? { message } : {}) },
      ]);
    const endpoint = taskIndependenceEndpoint(rootTaskId);
    if (!endpoint) {
      report('failed', INDEPENDENCE_FAILURE_MESSAGE);
      return;
    }
    try {
      const response = await this.deps.api.requestRaw('PUT', endpoint, { level }, {}, 30_000);
      const data = response.data as { level?: unknown; source?: unknown; default_level?: unknown } | null;
      if (response.status >= 400 || typeof data?.level !== 'string' || !INDEPENDENCE_LEVELS.has(data.level)) throw new Error(`HTTP ${response.status}`);
      report('applied', undefined, {
        level: data.level,
        source: typeof data.source === 'string' ? data.source : 'chain',
        defaultLevel: typeof data.default_level === 'string' && INDEPENDENCE_LEVELS.has(data.default_level) ? data.default_level : 'balanced',
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error(`[TaskIndependence] Could not change a task's independence level: ${String(error)}`);
      report('failed', INDEPENDENCE_FAILURE_MESSAGE);
    }
  }

  /** `AgentTaskResultWidgetWindowBuilder.onUnfocusedAgentTaskCompleted`: expand only when Auto-reopen on completion is on. */
  private async expandForUnfocusedCompletion(windowId: string): Promise<void> {
    if (!AGENT_TASK_WINDOW_KINDS.has(this.deps.windowManager.getWindowKind(windowId) ?? '')) return;
    try {
      const response = await this.deps.api.getJson<{ settings?: { auto_reopen_on_completion?: unknown } }>('/settings/agent-task');
      if (response.settings?.auto_reopen_on_completion !== true) return;
    } catch {
      return;
    }
    this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onExpandChromeForTaskCompletion', []);
  }
}
