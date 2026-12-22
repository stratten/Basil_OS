import { randomUUID } from 'node:crypto';
import type { AgentTaskHost } from '../agentTaskResult/agentTaskHost';
import type { BackendApiClient } from '../backend/backendApiClient';
import type { HostFirstInit } from '../bridge/hostFirstInit';
import type { WindowManager } from './windowManager';

const SCHEDULED_RUNS = 'scheduledRuns';
const PROACTIVE_SUGGESTIONS = 'proactiveSuggestions';

export interface MiniPanelHostDeps {
  api: BackendApiClient;
  windowManager: WindowManager;
  agentTasks: AgentTaskHost;
  hostFirst: HostFirstInit;
  getPort: () => number;
  /** The theme payload plus `processingRgb`, as both Swift panels send it. */
  getPanelTheme: () => Record<string, unknown>;
  getFonts: () => unknown;
  refreshAmbientSuggestionState: () => Promise<void>;
  /** `AssistantSessionWindowController.showFromSetupAssistant` with no model override. */
  openAssistantSession: (request: { instruction: string; contextText: string; applicationName: string | null }) => void;
}

interface AmbientSuggestionRecord {
  suggestion_id: string;
  capability: string;
  instruction: string;
  context_text: string;
  outcome: string;
  [key: string]: unknown;
}

function decodeSuggestion(payload: unknown): AmbientSuggestionRecord | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  const required = ['suggestion_id', 'capability', 'instruction', 'context_text', 'outcome'];
  return required.every((key) => typeof record[key] === 'string') ? (record as AmbientSuggestionRecord) : null;
}

/**
 * Ports of `ScheduledRunMiniPanelWindowController` and `AmbientSuggestionsPanelWindowController` with their AppDelegate observers. Both pages fetch their own rows over their own socket once initialized; the host decides when the panel is on screen and handles row actions.
 */
export class MiniPanelHost {
  private readonly suggestions = new Map<string, AmbientSuggestionRecord>();

  constructor(private readonly deps: MiniPanelHostDeps) {
    deps.windowManager.onPageLoaded((windowId) => {
      // `sendInitWhenPortReady`: the suggestions panel is initialized by the host and acknowledges with `ambientPanelReady`.
      if (windowId === PROACTIVE_SUGGESTIONS) {
        deps.hostFirst.start(windowId, 'window.basilAmbientSuggestions.onInit', () => [this.panelConfig(false)]);
      }
    });
  }

  private panelConfig(includeWsUrl: boolean): Record<string, unknown> {
    const port = this.deps.getPort();
    return {
      ...(includeWsUrl ? { wsUrl: `ws://localhost:${port}/ws` } : {}),
      port,
      theme: this.deps.getPanelTheme(),
      fonts: this.deps.getFonts(),
    };
  }

  handleBackendEvent(eventType: string, json: Record<string, unknown>): void {
    switch (eventType) {
      case 'scheduled_agent_task_run_started':
        this.orderFrontIfHidden(SCHEDULED_RUNS);
        return;
      case 'ambient_suggestion_status_changed': {
        const status = json.status;
        if (status && typeof status === 'object') this.callPanel(PROACTIVE_SUGGESTIONS, 'window.basilAmbientSuggestions.statusChanged', [status]);
        return;
      }
      case 'ambient_suggestion_created': {
        const suggestion = decodeSuggestion(json.suggestion);
        if (suggestion) this.upsertSuggestion(suggestion);
        return;
      }
      case 'ambient_suggestion_updated': {
        const suggestion = decodeSuggestion(json.suggestion);
        if (!suggestion) return;
        if (suggestion.outcome === 'suggested') this.upsertSuggestion(suggestion);
        else this.removeSuggestion(suggestion.suggestion_id);
        return;
      }
      default:
        return;
    }
  }

  /** `miniPanelBridge` messages from Scheduled Runs. */
  handleScheduledRunIntent(windowId: string, body: Record<string, unknown>): boolean {
    if (windowId !== SCHEDULED_RUNS) return false;
    switch (body.type) {
      case 'reactReady':
        this.deps.windowManager.callWindowGlobal(windowId, 'window.basilMiniPanel.onInit', [this.panelConfig(true)]);
        this.deps.windowManager.markRendererReady(windowId);
        return true;
      case 'openAgentTaskInResultWidget':
        if (typeof body.agentTaskId === 'string' && body.agentTaskId) {
          // Anchored to the capture window when one is open, as `handleScheduledRunRowClick` does.
          const capture = this.deps.windowManager.getRecord('agentTaskCapture')?.browserWindow;
          const anchorFrame = capture && !capture.isDestroyed() && capture.isVisible() ? capture.getBounds() : undefined;
          this.deps.agentTasks.showExistingAgentTask(body.agentTaskId, anchorFrame ? { anchorFrame } : {});
        }
        return true;
      case 'dismissRow':
        // Row dismissal is client-side in the page; the host keeps no row state.
        return true;
      case 'dismissPanel':
      case 'panelEmpty':
        this.deps.windowManager.applyVerb(windowId, 'hide');
        return true;
      case 'minimizePanel':
        this.minimize(windowId);
        return true;
      default:
        return false;
    }
  }

  private minimize(windowId: string): void {
    const win = this.deps.windowManager.getRecord(windowId)?.browserWindow;
    if (win && !win.isDestroyed()) win.minimize();
  }

  /** `ambientSuggestionsBridge` messages from Proactive Suggestions. `showModelPicker`, `requestResize`, and `toggleCollapsePanel` are owned by the shared router. */
  handleSuggestionIntent(windowId: string, body: Record<string, unknown>): boolean {
    if (windowId !== PROACTIVE_SUGGESTIONS) return false;
    switch (body.type) {
      case 'ambientPanelReady':
        this.deps.hostFirst.stop(windowId);
        if (!this.deps.hostFirst.hasSentInit(windowId)) {
          this.deps.windowManager.callWindowGlobal(windowId, 'window.basilAmbientSuggestions.onInit', [this.panelConfig(false)]);
          this.deps.hostFirst.markDelivered(windowId);
        }
        this.deps.windowManager.markRendererReady(windowId);
        return true;
      case 'acceptSuggestion':
        if (typeof body.suggestionId === 'string') void this.acceptSuggestion(body.suggestionId);
        return true;
      case 'rejectSuggestion':
        if (typeof body.suggestionId === 'string') void this.rejectSuggestion(body.suggestionId);
        return true;
      case 'dismissPanel':
        this.deps.windowManager.applyVerb(windowId, 'hide');
        return true;
      case 'minimizePanel':
        this.minimize(windowId);
        return true;
      case 'ambientRuntimeChanged':
        void this.deps.refreshAmbientSuggestionState();
        return true;
      default:
        return false;
    }
  }

  showProactiveSuggestions(): void {
    this.orderFrontIfHidden(PROACTIVE_SUGGESTIONS);
  }

  private orderFrontIfHidden(windowId: string): void {
    const record = this.deps.windowManager.getRecord(windowId);
    if (record && !record.browserWindow.isDestroyed()) {
      if (record.browserWindow.isMinimized()) record.browserWindow.restore();
      if (!record.browserWindow.isVisible()) {
        this.deps.windowManager.placeHiddenWindowForReveal(windowId);
        record.browserWindow.showInactive();
      }
      return;
    }
    this.deps.windowManager.openOrFocus(windowId);
  }

  private callPanel(windowId: string, globalPath: string, args: unknown[]): void {
    if (!this.deps.windowManager.getRecord(windowId)) return;
    this.deps.windowManager.callWhenReady(windowId, globalPath, args);
  }

  private upsertSuggestion(suggestion: AmbientSuggestionRecord): void {
    this.suggestions.set(suggestion.suggestion_id, suggestion);
    this.orderFrontIfHidden(PROACTIVE_SUGGESTIONS);
    this.callPanel(PROACTIVE_SUGGESTIONS, 'window.basilAmbientSuggestions.upsertSuggestion', [suggestion]);
  }

  private removeSuggestion(suggestionId: string): void {
    this.suggestions.delete(suggestionId);
    this.callPanel(PROACTIVE_SUGGESTIONS, 'window.basilAmbientSuggestions.removeSuggestion', [suggestionId]);
  }

  private async acceptSuggestion(suggestionId: string): Promise<void> {
    const suggestion = this.suggestions.get(suggestionId);
    if (!suggestion) return;
    this.launch(suggestion);
    this.removeSuggestion(suggestionId);
    await this.postOutcome(suggestionId, 'accepted');
  }

  private async rejectSuggestion(suggestionId: string): Promise<void> {
    this.removeSuggestion(suggestionId);
    await this.postOutcome(suggestionId, 'rejected');
  }

  private postOutcome(suggestionId: string, outcome: string): Promise<unknown> {
    return this.deps.api
      .postJson(`/ambient-suggestions/suggestions/${encodeURIComponent(suggestionId)}/outcome`, { outcome })
      .catch(() => null);
  }

  /** `AmbientSuggestionLaunchHelper.launch`. */
  private launch(suggestion: AmbientSuggestionRecord): void {
    if (suggestion.capability === 'agent_task') {
      const agentTaskId = randomUUID().toUpperCase();
      const prompt = `${suggestion.instruction}\n\nContext:\n${suggestion.context_text}`;
      this.deps.agentTasks.installNewAgent({ agentTaskId, initialAgentTask: prompt });
      void this.deps.api.postJson('/api/v1/agent-tasks/process', { agent_task: prompt, agent_task_id: agentTaskId }, 600_000).catch((error: unknown) => {
        // eslint-disable-next-line no-console
        console.warn('[BasilDesktop] Failed to launch ambient Paprika suggestion:', error instanceof Error ? error.message : error);
      });
    } else if (suggestion.capability === 'assistant_session') {
      this.deps.openAssistantSession({
        instruction: suggestion.instruction,
        contextText: suggestion.context_text,
        applicationName: typeof suggestion.app_name === 'string' ? suggestion.app_name : null,
      });
    }
  }
}
