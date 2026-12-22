import { randomUUID } from 'node:crypto';
import type { WindowManager } from '../windows/windowManager';
import { AgentTaskCaptureModel, type AgentTaskCaptureModelDeps, type FollowUpCaptureSnapshot } from './agentTaskCaptureModel';

const RESULT_WINDOW_KINDS = new Set(['agentTaskResult', 'detachedAgentTaskResult']);
const REGISTER_DELAY_MS = 100;
/** `AgentTaskResultWebView.followUpCaptureBusyMessage`. */
export const FOLLOW_UP_CAPTURE_BUSY_MESSAGE = 'Another task window is recording.';

export interface AgentTaskFollowUpCaptureDeps {
  windowManager: WindowManager;
  modelDeps: () => AgentTaskCaptureModelDeps;
  /** `showAgentTaskCaptureWidget(preGeneratedAgentTaskId:)` for `startNewAgentTaskCapture`. */
  showCaptureWidget: (preGeneratedAgentTaskId: string) => void;
}

interface OwnerStatus {
  agentTaskId: string | null;
  isProcessing: boolean;
  supportsFollowUp: boolean;
}

interface FollowUpRecording {
  model: AgentTaskCaptureModel;
  followUpId: string;
  rootTaskId: string;
  previousTaskId: string;
  lastSnapshot: string;
  lastReferences: string;
}

/** `AgentTaskFollowUpCaptureLease`: one follow-up recording across every task window. */
export class FollowUpCaptureLease {
  private owner: { id: string; complete: () => void; cancel: () => void } | null = null;

  get ownerId(): string | null {
    return this.owner?.id ?? null;
  }

  acquire(id: string, complete: () => void, cancel: () => void): boolean {
    if (this.owner) return false;
    this.owner = { id, complete, cancel };
    return true;
  }

  release(id: string): void {
    if (this.owner?.id === id) this.owner = null;
  }

  completeActiveCapture(): boolean {
    if (!this.owner) return false;
    this.owner.complete();
    return true;
  }

  cancelActiveCapture(): boolean {
    if (!this.owner) return false;
    this.owner.cancel();
    return true;
  }
}

/**
 * The inline follow-up recordings of the Paprika result surfaces: `AgentTaskResultWidgetFollowUpCapture` (standalone window), `DetachedAgentTaskWindowController`, and `AgentTaskResultEmbeddedHost+FollowUpCapture` (the Board's tab), plus `AgentTaskFollowUpFocusRegistry`. Each surface is one owner, keyed by its window id.
 */
export class AgentTaskFollowUpCaptures {
  readonly lease = new FollowUpCaptureLease();
  private readonly statuses = new Map<string, OwnerStatus>();
  private readonly recordings = new Map<string, FollowUpRecording>();

  constructor(private readonly deps: AgentTaskFollowUpCaptureDeps) {
    deps.windowManager.onPresentationClosed((windowId) => this.forgetWindow(windowId));
  }

  get hasActiveLease(): boolean {
    return this.lease.ownerId !== null;
  }

  /** The `agentStatusChanged` row each owner last reported, as `AgentTaskFollowUpFocusRegistry.update`. */
  updateStatus(windowId: string, status: OwnerStatus): void {
    if (!this.isResultSurface(windowId)) return;
    this.statuses.set(windowId, status);
  }

  /** `startFocusedFollowUp()`: the task window that is key right now, if its focused task can take a follow-up. The Board's tab is asked whether its host window is key. */
  startFocusedFollowUp(): boolean {
    const wm = this.deps.windowManager;
    for (const [windowId, status] of this.statuses) {
      const hostId = windowId.includes('@') ? windowId.slice(windowId.indexOf('@') + 1) : windowId;
      const host = wm.browserWindowFor(hostId);
      if (!host || !host.isFocused() || !host.isVisible()) continue;
      if (windowId.includes('@') && !wm.listEmbeddedViewIds().includes(windowId)) continue;
      if (!status.supportsFollowUp || status.isProcessing || !status.agentTaskId) return false;
      this.start(windowId, status.agentTaskId, status.agentTaskId);
      return true;
    }
    return false;
  }

  /** Files dropped on a task window attach to its recording while one runs (`routeFileDropsToFollowUpCapture`). Returns false when there is none. */
  addDroppedPaths(windowId: string, paths: string[]): boolean {
    const recording = this.recordings.get(windowId);
    if (!recording || !recording.model.isCapturing || recording.model.hasCompleted) return false;
    recording.model.addReferencePaths(paths);
    return true;
  }

  handleBackendEvent(eventType: string, json: Record<string, unknown>): void {
    for (const recording of [...this.recordings.values()]) recording.model.handleBackendEvent(eventType, json);
  }

  /** The follow-up intents of a result page. Returns false for anything else. */
  handleIntent(windowId: string, body: Record<string, unknown>): boolean {
    if (!this.isResultSurface(windowId)) return false;
    const detached = this.deps.windowManager.getWindowKind(windowId) === 'detachedAgentTaskResult';
    const str = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : '');
    switch (body.type) {
      case 'startFollowUpCapture':
        if (str('rootTaskId')) this.start(windowId, str('rootTaskId'), str('previousTaskId') || null);
        return true;
      case 'stopFollowUpCapture':
        this.recordings.get(windowId)?.model.completeCapture();
        return true;
      case 'cancelFollowUpCapture':
        this.cancel(windowId);
        return true;
      case 'removeFollowUpCaptureReference': {
        const recording = this.recordings.get(windowId);
        if (recording && recording.model.isCapturing && !recording.model.hasCompleted && typeof body.index === 'number') {
          recording.model.removeReferencePath(body.index);
        }
        return true;
      }
      case 'startNewAgentTaskCapture':
        if (!detached && str('preGeneratedId')) this.deps.showCaptureWidget(str('preGeneratedId'));
        return true;
      case 'stopNewAgentTaskCapture':
      case 'cancelNewAgentTaskCapture':
        // The capture widget owns its own lifecycle; Swift leaves these unhandled.
        return true;
      case 'startRefinementRecording':
      case 'stopRefinementRecording':
        if (!detached) this.sendCaptureState(windowId, 'refinement', body.type === 'startRefinementRecording', '', 0, 0);
        return true;
      default:
        return false;
    }
  }

  /** `handleFollowUpCaptureStart(rootTaskId:previousTaskId:)`. */
  private start(windowId: string, rootTaskId: string, previousTaskId: string | null): void {
    if (this.recordings.has(windowId)) return;
    const resolvedPreviousTaskId = previousTaskId ?? rootTaskId;
    const followUpId = randomUUID().toUpperCase();
    const model = new AgentTaskCaptureModel(this.deps.modelDeps(), {
      rootTaskId,
      previousTaskId: resolvedPreviousTaskId,
      preGeneratedAgentTaskId: followUpId,
    });
    const acquired = this.lease.acquire(
      windowId,
      () => model.completeCapture(),
      () => model.cancelCapture(),
    );
    if (!acquired) {
      model.dispose();
      this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onFollowUpCaptureRefused', [FOLLOW_UP_CAPTURE_BUSY_MESSAGE]);
      return;
    }
    const recording: FollowUpRecording = { model, followUpId, rootTaskId, previousTaskId: resolvedPreviousTaskId, lastSnapshot: '', lastReferences: '' };
    this.recordings.set(windowId, recording);

    model.onCaptureComplete = () => {
      const attachedPaths = [...model.referencePaths];
      this.sendCaptureState(windowId, 'followUp', false, '', 0, 0, true);
      this.finish(windowId, recording);
      setTimeout(() => {
        this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onRegisterNewAgent', [
          {
            agentTaskId: followUpId,
            rootTaskId,
            previousTaskId: resolvedPreviousTaskId,
            ...(attachedPaths.length > 0 ? { referencePaths: attachedPaths } : {}),
          },
        ]);
      }, REGISTER_DELAY_MS);
    };
    model.onCaptureCanceled = () => {
      if (this.recordings.get(windowId) !== recording) return;
      this.finish(windowId, recording);
      this.sendCaptureState(windowId, 'followUp', false, '', 0, 0);
    };
    const publish = () => {
      if (this.recordings.get(windowId) !== recording || !model.isCapturing) return;
      this.publishSnapshot(windowId, recording, model.followUpSnapshot);
      this.publishReferences(windowId, recording);
    };
    model.onChange = publish;
    model.onAudioLevel = publish;

    this.sendCaptureState(windowId, 'followUp', true, '', 0, 0);
    this.publishReferences(windowId, recording);
    model.startCapture();
  }

  /** `handleFollowUpCaptureCancel()`. */
  private cancel(windowId: string): void {
    const recording = this.recordings.get(windowId);
    if (!recording) {
      this.lease.release(windowId);
      return;
    }
    recording.model.cancelCapture();
    if (this.recordings.get(windowId) === recording) {
      this.finish(windowId, recording);
      this.sendCaptureState(windowId, 'followUp', false, '', 0, 0);
    }
  }

  private finish(windowId: string, recording: FollowUpRecording): void {
    if (this.recordings.get(windowId) === recording) this.recordings.delete(windowId);
    recording.model.dispose();
    this.lease.release(windowId);
  }

  private forgetWindow(windowId: string): void {
    this.statuses.delete(windowId);
    const recording = this.recordings.get(windowId);
    if (recording) {
      recording.model.cancelCapture();
      this.finish(windowId, recording);
    }
    this.lease.release(windowId);
  }

  private publishSnapshot(windowId: string, recording: FollowUpRecording, snapshot: FollowUpCaptureSnapshot): void {
    const key = `${snapshot.words}|${snapshot.audioLevel}|${snapshot.silenceSecondsRemaining}`;
    if (key === recording.lastSnapshot) return;
    recording.lastSnapshot = key;
    this.sendCaptureState(windowId, 'followUp', true, snapshot.words, snapshot.audioLevel, snapshot.silenceSecondsRemaining);
  }

  /** `mirrorFollowUpCaptureReferences(of:)`, starting with the current list so a new recording clears the last one's. */
  private publishReferences(windowId: string, recording: FollowUpRecording): void {
    const key = JSON.stringify(recording.model.referencePaths);
    if (key === recording.lastReferences) return;
    recording.lastReferences = key;
    this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onFollowUpCaptureReferencesChanged', [[...recording.model.referencePaths]]);
  }

  /** `sendCaptureStateChanged`. */
  private sendCaptureState(windowId: string, type: string, isCapturing: boolean, wordsDetected: string, audioLevel: number, silenceProgress: number, submitted = false): void {
    this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onCaptureStateChanged', [
      { type, isCapturing, wordsDetected, audioLevel, silenceProgress, submitted },
    ]);
  }

  private isResultSurface(windowId: string): boolean {
    return RESULT_WINDOW_KINDS.has(this.deps.windowManager.getWindowKind(windowId) ?? '');
  }
}
