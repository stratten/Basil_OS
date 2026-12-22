import type { AgentTaskCaptureWindow } from './agentTaskCaptureWindow';
import type { AgentTaskFollowUpCaptures } from './agentTaskFollowUpCapture';

const HOTKEY_DEBOUNCE_MS = 300;
const CAPTURE_EVENTS = new Set(['agent_task_word_detected', 'agent_task_silence_progress', 'agent_task_capture_complete']);

export interface AgentTaskCaptureCoordinatorDeps {
  captureWindow: AgentTaskCaptureWindow;
  followUps: AgentTaskFollowUpCaptures;
  /** `AudioCaptureService.blockingRecordingOwners()`. */
  blockingOwners: () => string[];
  /** `WebSocketService.checkCanAcceptAgentTask()`. */
  canAcceptAgentTask: () => boolean;
  postJson: (routePath: string, body: unknown, timeoutMs?: number) => Promise<unknown>;
  getJson: (routePath: string, timeoutMs?: number) => Promise<unknown>;
  /** Whether the `agent_task` binding is a double press, which has no push-to-talk release. */
  isDoublePressBinding: () => boolean;
  /** Arms or disarms the global Escape binding for the agent task source. */
  setEscapeActive: (active: boolean) => void;
  now?: () => number;
}

/** `HotkeyService.backendAcceptedWakeWord`: a body without a boolean `accepted` counts as accepted. */
export function backendAcceptedWakeWord(body: unknown): boolean {
  if (!body || typeof body !== 'object') return true;
  const accepted = (body as { accepted?: unknown }).accepted;
  return typeof accepted === 'boolean' ? accepted : true;
}

/** `preferences.agent_task` push-to-talk settings from `GET /settings`. */
export function pushToTalkSettings(body: unknown): { enabled: boolean; thresholdMs: number } | null {
  const prefs = body && typeof body === 'object' ? (body as { preferences?: unknown }).preferences : null;
  const agentTask = prefs && typeof prefs === 'object' ? (prefs as { agent_task?: unknown }).agent_task : null;
  if (!agentTask || typeof agentTask !== 'object') return null;
  const record = agentTask as Record<string, unknown>;
  if (typeof record.enable_push_to_talk !== 'boolean' || typeof record.push_to_talk_threshold_ms !== 'number') return null;
  return { enabled: record.enable_push_to_talk, thresholdMs: record.push_to_talk_threshold_ms };
}

/**
 * `HotkeyHandler_AgentTask`, `HotkeyHandler_AgentTaskInstantCapture`, the agent task half of `HotkeyHandler_RecordingState`, and `WebSocketService_AgentTask.handleAgentTaskStarted`: the gates that decide whether a press or a wake word completes, continues, or starts a Paprika capture.
 */
export class AgentTaskCaptureCoordinator {
  private lastHotkeyAt = Number.NEGATIVE_INFINITY;
  private pressRecorded = false;
  private escapeActive = false;

  constructor(private readonly deps: AgentTaskCaptureCoordinatorDeps) {}

  /** `RecordingStateChanged` for `source: "agentTask"`: Escape is registered while the capture window records or a follow-up holds the lease. */
  refreshEscape(): void {
    const active = this.deps.captureWindow.capturingModel !== null || this.deps.followUps.hasActiveLease;
    if (active === this.escapeActive) return;
    this.escapeActive = active;
    this.deps.setEscapeActive(active);
  }

  /** The Escape half of `handleEscapeKeyPress` for Paprika: the capture window, then the follow-up lease owner. */
  handleEscape(): void {
    if (this.deps.captureWindow.capturingModel) this.deps.captureWindow.cancelActiveCapture();
    if (this.deps.followUps.hasActiveLease) this.deps.followUps.lease.cancelActiveCapture();
    this.refreshEscape();
  }

  /** The `agent_task` binding's press and release. */
  async handleHotkey(phase: 'press' | 'release', holdDurationMs: number): Promise<void> {
    if (phase === 'press') {
      if (!this.shouldHandleHotkey()) return;
      this.pressRecorded = true;
      await this.handleAgentTaskHotkey();
      return;
    }
    if (!this.pressRecorded || this.deps.isDoublePressBinding()) return;
    this.pressRecorded = false;
    await this.handleAgentTaskKeyRelease(holdDurationMs);
  }

  /** `handleAgentTaskHotkey()`: complete a capture, complete a follow-up, start a follow-up in the key task window, or open a new capture. */
  async handleAgentTaskHotkey(): Promise<void> {
    const capturing = this.deps.captureWindow.capturingModel;
    if (capturing) {
      capturing.completeCapture();
      return;
    }
    if (this.deps.followUps.lease.completeActiveCapture()) return;
    const blocking = this.deps.blockingOwners();
    if (blocking.length > 0) {
      // eslint-disable-next-line no-console
      console.info(`[AGENT_TASK] Voice capture blocked by active microphone owner(s): ${blocking.join(', ')}`);
      return;
    }
    if (this.deps.followUps.startFocusedFollowUp()) return;
    await this.beginDefaultAgentTaskCapture();
  }

  /** `beginDefaultAgentTaskCapture()`: show the capture window before the backend answers, armed to treat its `agent_task_capture_started` as the acknowledgment. */
  async beginDefaultAgentTaskCapture(): Promise<void> {
    if (!this.deps.canAcceptAgentTask()) {
      await this.startAgentTaskCapture();
      return;
    }
    await this.deps.captureWindow.show(null, true);
    const accepted = await this.startAgentTaskCapture();
    if (!accepted) this.deps.captureWindow.dismissAfterBackendRejection();
  }

  /** `startAgentTaskCapture()`: the hotkey's wake-word callback. */
  async startAgentTaskCapture(): Promise<boolean> {
    try {
      const body = await this.deps.postJson('/api/v1/voice-listener/wake-word-callback', { wake_phrase: 'hotkey_initiated', hotkey_mode: true }, 30_000);
      return backendAcceptedWakeWord(body);
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error(`[AGENT_TASK] Failed to start agentTask capture: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** `handleAgentTaskKeyRelease(pressDuration:)`: with push-to-talk on, a hold at or past the threshold finishes the capture. */
  private async handleAgentTaskKeyRelease(holdDurationMs: number): Promise<void> {
    let settings: { enabled: boolean; thresholdMs: number } | null = null;
    try {
      settings = pushToTalkSettings(await this.deps.getJson('/settings'));
    } catch {
      return;
    }
    if (!settings?.enabled || holdDurationMs < settings.thresholdMs) return;
    this.deps.captureWindow.capturingModel?.completeCapture();
  }

  /** The backend events Paprika capture listens to. */
  handleBackendEvent(eventType: string, json: Record<string, unknown>): void {
    if (eventType === 'agent_task_capture_started') {
      this.handleAgentTaskStarted();
      return;
    }
    if (!CAPTURE_EVENTS.has(eventType)) return;
    this.deps.captureWindow.handleBackendEvent(eventType, json);
    this.deps.followUps.handleBackendEvent(eventType, json);
  }

  /** `handleAgentTaskStarted(json:)`: a wake word, or the backend acknowledging the hotkey's own capture window. */
  private handleAgentTaskStarted(): void {
    if (this.deps.captureWindow.consumeBackendAcknowledgment()) return;
    const capturing = this.deps.captureWindow.capturingModel;
    if (capturing) {
      capturing.completeCapture();
      return;
    }
    if (this.deps.followUps.lease.completeActiveCapture()) return;
    const blocking = this.deps.blockingOwners();
    if (blocking.length > 0) {
      // eslint-disable-next-line no-console
      console.info(`[AGENT_TASK wake] Voice capture blocked by active microphone owner(s): ${blocking.join(', ')}`);
      return;
    }
    if (this.deps.followUps.startFocusedFollowUp()) return;
    void this.deps.captureWindow.show();
  }

  /** `shouldHandleHotkey()`: presses closer than 300 ms apart are dropped. */
  private shouldHandleHotkey(): boolean {
    const now = this.deps.now ? this.deps.now() : Date.now();
    if (now - this.lastHotkeyAt < HOTKEY_DEBOUNCE_MS) return false;
    this.lastHotkeyAt = now;
    return true;
  }
}
