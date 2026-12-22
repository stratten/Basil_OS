import { randomUUID } from 'node:crypto';
import type { AuthService } from '../auth/authService';
import type { BackendApiClient } from '../backend/backendApiClient';
import { HOTKEY_ROW_CATALOG, type BackendHotkeyBinding } from '../hotkeys/hotkeySync';
import type { HotkeySystemState } from '../hotkeys/hotkeyConflicts';
import { bindingFromPage, bindingPayload, parseDisplayString } from '../hotkeys/hotkeyModel';
import type { HotkeyRecorder } from '../hotkeys/hotkeyRecorder';
import { observeSetupAgentTask, type AgentTaskObservation } from './setupAgentTaskObserver';
import { SetupAccountActions, saveSetupReferencePdf, startSetupConnectionAuth, type SetupActionResult } from './setupAccountActions';
import { SETUP_HOTKEY_ERRORS, SetupHotkeyWorkflow, setupHotkeyMessage } from './setupHotkeyWorkflow';
import { openSetupSystemSettings, type HelperForward } from './setupPermissions';

export interface AssistantSessionOutcome {
  sessionId: string | null;
  status: string;
  resultText: string | null;
  errorMessage: string | null;
}

/** `AssistantSessionWindowController.showFromSetupAssistant`: opens Dill with the setup agent's instruction and model and reports when the session starts and ends. */
export interface SetupAssistantSessionLauncher {
  showFromSetupAssistant(
    request: { instruction: string; contextText: string | null; applicationName: string | null; modelId: string | null },
    callbacks: { onSessionStarted(sessionId: string): void; onSessionTerminal(outcome: AssistantSessionOutcome): void },
  ): void;
}

export interface SetupAssistantHostDeps {
  api: BackendApiClient;
  auth: AuthService;
  forward: HelperForward;
  openExternal(url: string): Promise<void>;
  runWindowScript(windowId: string, script: string): void;
  reportProblem(source: string, detail: string | null, openReport: boolean): Promise<void>;
  chooseSavePath(windowId: string, suggestedFilename: string): Promise<string | null>;
  writeFileAtomically(filePath: string, data: Buffer): Promise<void>;
  hotkeyRecorder: HotkeyRecorder;
  readHotkeySystemState(): Promise<HotkeySystemState>;
  /** PUT `/settings/hotkeys`, then the helper's hotkeys and an open Settings Hotkeys tab are refreshed. */
  saveHotkeys(bindings: Record<string, BackendHotkeyBinding>): Promise<void>;
  /** `installNewAgentFromSetup`: the setup pane when it can open, otherwise the floating task window. */
  showLaunchedTask(windowId: string, agentTaskId: string, prompt: string): Promise<void>;
  assistantSessions(): SetupAssistantSessionLauncher | null;
  windowActions: {
    restart(): void;
    close(windowId: string): void;
    minimize(windowId: string): void;
    collapse(windowId: string): void;
    expand(windowId: string): void;
    growForConversation(windowId: string): void;
    closeTaskPane(windowId: string): void;
    continueFromPermissions(windowId: string): void;
    requestPermissionStatus(windowId: string): void;
    requestPermission(windowId: string, kind: unknown): void;
  };
  sleep?: (ms: number) => Promise<void>;
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const trimmedOrNull = (value: unknown): string | null => {
  const trimmed = text(value)?.trim();
  return trimmed ? trimmed : null;
};

/** Port of `SetupAssistantWebView.Coordinator` and `SetupPermissionsWebView.Coordinator`: both pages post `{name, payload, requestId}` to the `setupAssistant` handler and get `setupAssistantActionResult` events back. */
export class SetupAssistantHost {
  private readonly account: SetupAccountActions;
  private readonly hotkeys: SetupHotkeyWorkflow;
  private readonly observerCancels = new Map<string, () => void>();

  constructor(private readonly deps: SetupAssistantHostDeps) {
    this.account = new SetupAccountActions({ auth: deps.auth, openExternal: deps.openExternal });
    this.hotkeys = new SetupHotkeyWorkflow(
      {
        load: async () => ((await deps.api.getJson<{ settings?: Record<string, BackendHotkeyBinding> }>('/settings/hotkeys'))?.settings ?? {}),
        save: (bindings) => deps.saveHotkeys(bindings),
      },
      HOTKEY_ROW_CATALOG,
      deps.readHotkeySystemState,
    );
  }

  handleMessage(windowId: string, body: Record<string, unknown>): void {
    const name = text(body.name);
    if (!name) return;
    const payload = record(body.payload);
    const requestId = text(body.requestId);
    const actions = this.deps.windowActions;
    switch (name) {
      case 'setupAssistantReady':
        return;
      case 'requestPermissionStatus':
        return actions.requestPermissionStatus(windowId);
      case 'requestPermission':
        return actions.requestPermission(windowId, payload.kind);
      case 'continueSetupAssistant':
        return actions.continueFromPermissions(windowId);
      case 'openSystemSettings':
        // The assistant always opens the general Privacy pane; the permissions page opens the pane for the kind it names.
        void openSetupSystemSettings(windowId === 'permissions' ? payload.kind : null, this.deps.forward);
        return;
      case 'restartApplication':
        return actions.restart();
      case 'closeSetupAssistant':
        return actions.close(windowId);
      case 'minimizeSetupAssistant':
        return actions.minimize(windowId);
      case 'collapseSetupAssistant':
        return actions.collapse(windowId);
      case 'expandSetupAssistant':
        return actions.expand(windowId);
      case 'growSetupAssistantForConversation':
        return actions.growForConversation(windowId);
      case 'closeSetupTaskPane':
        return actions.closeTaskPane(windowId);
      case 'reportProblem':
      case 'showDiagnosticLogs':
        void this.deps.reportProblem(text(payload.source) ?? 'setup_assistant', text(payload.detail), name === 'reportProblem');
        return;
      case 'openConnectionAuth':
        return this.answer(windowId, requestId, startSetupConnectionAuth(payload, { api: this.deps.api, openExternal: this.deps.openExternal, sleep: this.deps.sleep }));
      case 'launchAgentTaskOffer':
        return this.launchAgentTaskOffer(windowId, payload, requestId);
      case 'launchAssistantSessionOffer':
        return this.launchAssistantSessionOffer(windowId, payload, requestId);
      case 'saveSetupReferencePdf':
        return this.answer(windowId, requestId, saveSetupReferencePdf(payload, { chooseSavePath: (suggested) => this.deps.chooseSavePath(windowId, suggested), writeFileAtomically: this.deps.writeFileAtomically }));
      case 'setupAccountLogin':
        return this.answer(windowId, requestId, this.account.login(payload));
      case 'setupAccountSignup':
        return this.answer(windowId, requestId, this.account.signup(payload));
      case 'setupAccountGoogleSignIn':
        return this.answer(windowId, requestId, this.account.googleSignIn());
      case 'setupAccountOpenPaymentSetup':
        return this.answer(windowId, requestId, this.account.openPaymentSetup());
      case 'setupAccountRefresh':
        return this.answer(windowId, requestId, this.account.refresh());
      case 'evaluateSetupHotkeys':
        return this.answer(windowId, requestId, this.evaluateHotkeys());
      case 'applySetupHotkey':
        return this.answer(windowId, requestId, this.applyHotkey(payload));
      case 'resolveSetupHotkeys':
        return this.answer(windowId, requestId, this.resolveHotkeys(payload));
      case 'captureSetupHotkey':
        return this.captureHotkey(windowId, payload, requestId);
      case 'cancelSetupHotkeyCapture':
        this.deps.hotkeyRecorder.cancel();
        return;
      default:
        // eslint-disable-next-line no-console
        console.warn(`[SetupAssistant] Unknown bridge action: ${name}`);
    }
  }

  /** The setup window closed: its pollers have no page to report to, and a recording it started ends. */
  windowClosed(windowId: string): void {
    this.observerCancels.get(windowId)?.();
    this.observerCancels.delete(windowId);
    this.deps.hotkeyRecorder.cancel();
  }

  /** The script that delivers an action's answer (`dispatchActionResult`). A message without a request id gets no answer. */
  dispatchActionResult(windowId: string, requestId: string | null, result: SetupActionResult): void {
    if (!requestId) return;
    const detail = { requestId, status: result.status, message: result.message, resultPayload: result.resultPayload ?? {} };
    this.deps.runWindowScript(windowId, `window.dispatchEvent(new CustomEvent('setupAssistantActionResult', { detail: ${JSON.stringify(detail)} }));`);
  }

  private answer(windowId: string, requestId: string | null, pending: Promise<SetupActionResult>): void {
    void pending.then(
      (result) => this.dispatchActionResult(windowId, requestId, result),
      (error) => this.dispatchActionResult(windowId, requestId, { status: 'failed', message: error instanceof Error ? error.message : String(error) }),
    );
  }

  private emitAgentTaskObservation(windowId: string, observation: AgentTaskObservation): void {
    this.deps.runWindowScript(windowId, `window.dispatchEvent(new CustomEvent('setupAssistantAgentTaskObservation', { detail: ${JSON.stringify(observation)} }));`);
  }

  private emitAssistantSessionObservation(windowId: string, outcome: AssistantSessionOutcome & { sessionId: string }): void {
    const detail: Record<string, unknown> = { assistantSessionId: outcome.sessionId, kind: 'terminal', status: outcome.status };
    if (outcome.resultText) detail.resultText = outcome.resultText;
    if (outcome.errorMessage) detail.errorMessage = outcome.errorMessage;
    this.deps.runWindowScript(windowId, `window.dispatchEvent(new CustomEvent('setupAssistantAssistantSessionObservation', { detail: ${JSON.stringify(detail)} }));`);
  }

  /** Tasks launched from setup inherit the setup agent's model route, so they never fall back to a local model whose context they overflow. */
  private launchAgentTaskOffer(windowId: string, payload: Record<string, unknown>, requestId: string | null): void {
    const offer = record(payload.offer);
    const prompt = trimmedOrNull(offer.prompt);
    if (!prompt) {
      this.dispatchActionResult(windowId, requestId, { status: 'failed', message: "I didn't receive a prompt for that task, so I couldn't start it." });
      return;
    }
    const modelId = trimmedOrNull(offer.model_id);
    const agentTaskId = randomUUID().toUpperCase();
    void this.deps.showLaunchedTask(windowId, agentTaskId, prompt);
    this.dispatchActionResult(windowId, requestId, { status: 'executed', message: "I handed that task to Paprika — I'll narrate the result when it's back.", resultPayload: { agentTaskId } });
    const body: Record<string, unknown> = { agent_task: prompt, agent_task_id: agentTaskId };
    if (modelId) body.model_id = modelId;
    void this.deps.api.postJson('/api/v1/agent-tasks/process', body, 600_000).catch((error) => {
      // eslint-disable-next-line no-console
      console.error('[SetupAssistant] Failed to launch setup AgentTask:', error);
    });
    let canceled = false;
    const previous = this.observerCancels.get(windowId);
    this.observerCancels.set(windowId, () => {
      previous?.();
      canceled = true;
    });
    void observeSetupAgentTask(agentTaskId, { api: this.deps.api, emit: (observation) => this.emitAgentTaskObservation(windowId, observation), sleep: this.deps.sleep }, () => canceled);
  }

  /** The session id comes from the backend once Dill starts, so the answer waits for it, with a 30 second fallback so the page never spins forever. */
  private launchAssistantSessionOffer(windowId: string, payload: Record<string, unknown>, requestId: string | null): void {
    const actionPayload = record(record(payload.action).payload);
    const instruction = text(actionPayload.instruction) ?? text(actionPayload.prompt) ?? 'Help me with this.';
    let answered = false;
    const answerOnce = (result: SetupActionResult) => {
      if (answered) return;
      answered = true;
      this.dispatchActionResult(windowId, requestId, result);
    };
    const launcher = this.deps.assistantSessions();
    if (!launcher) {
      answerOnce({ status: 'failed', message: "Dill couldn't start. Try again, or pick a different email." });
      return;
    }
    launcher.showFromSetupAssistant(
      { instruction, contextText: text(actionPayload.contextText), applicationName: text(actionPayload.applicationName), modelId: trimmedOrNull(actionPayload.model_id) },
      {
        onSessionStarted: (sessionId) => answerOnce({ status: 'executed', message: 'I handed that to Dill — the draft will stream in shortly.', resultPayload: { assistantSessionId: sessionId } }),
        onSessionTerminal: (outcome) => {
          if (outcome.sessionId === null) answerOnce({ status: 'failed', message: outcome.errorMessage ?? "Dill couldn't start. Try again, or pick a different email." });
          if (!outcome.sessionId) return;
          this.emitAssistantSessionObservation(windowId, { ...outcome, sessionId: outcome.sessionId });
        },
      },
    );
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    void sleep(30_000).then(() => answerOnce({ status: 'failed', message: "Dill didn't get a chance to start — give it another try." }));
  }

  private async evaluateHotkeys(): Promise<SetupActionResult> {
    try {
      return { status: 'executed', message: 'Checked your hotkeys.', resultPayload: await this.hotkeys.evaluate() };
    } catch (error) {
      return { status: 'failed', message: setupHotkeyMessage(error) };
    }
  }

  private async applyHotkey(payload: Record<string, unknown>): Promise<SetupActionResult> {
    const id = text(payload.id);
    const requested = bindingFromPage(payload.binding);
    if (!id || !requested) return { status: 'failed', message: "I didn't receive the keys to save." };
    const checkOnly = payload.checkOnly === true;
    try {
      const outcome = await this.hotkeys.apply(id, requested, payload.acknowledgeConflict === true, checkOnly);
      const message = outcome.saved ? (checkOnly ? 'Those keys are free.' : 'Saved your hotkey.') : 'Those keys clash with something else.';
      return { status: 'executed', message, resultPayload: outcome.payload };
    } catch (error) {
      return { status: 'failed', message: setupHotkeyMessage(error) };
    }
  }

  private async resolveHotkeys(payload: Record<string, unknown>): Promise<SetupActionResult> {
    const excluded = new Set(Array.isArray(payload.excludeIds) ? payload.excludeIds.filter((id): id is string => typeof id === 'string') : []);
    try {
      const outcome = await this.hotkeys.resolveConflicts(excluded);
      return { status: 'executed', message: outcome.changed ? 'Switched the hotkeys that clashed.' : 'No hotkey needed changing.', resultPayload: outcome.payload };
    } catch (error) {
      return { status: 'failed', message: setupHotkeyMessage(error) };
    }
  }

  /** A recording the page abandoned is ended first, which answers its request as canceled. */
  private captureHotkey(windowId: string, payload: Record<string, unknown>, requestId: string | null): void {
    const id = text(payload.id);
    if (!id || !HOTKEY_ROW_CATALOG.some((row) => row.id === id)) {
      this.dispatchActionResult(windowId, requestId, { status: 'failed', message: SETUP_HOTKEY_ERRORS.unknownHotkey });
      return;
    }
    this.deps.hotkeyRecorder.cancel();
    this.deps.hotkeyRecorder.start(
      windowId,
      (display) => this.dispatchActionResult(windowId, requestId, { status: 'executed', message: 'Captured those keys.', resultPayload: { captured: true, binding: bindingPayload(parseDisplayString(display, true)) } }),
      () => this.dispatchActionResult(windowId, requestId, { status: 'executed', message: 'Stopped listening for keys.', resultPayload: { captured: false } }),
    );
  }
}
