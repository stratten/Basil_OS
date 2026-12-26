import {
  AGENT_TASK_CHAIN_EXPANSIONS,
  AGENT_TASK_INDEPENDENCE_LEVELS,
  AGENT_TASK_MODALITIES,
  ASSISTANT_OUTPUT_PASTE_MODES,
  ASSISTANT_SESSION_MODALITIES,
  isOneOf,
  type ReasoningDefaultsModel,
} from './reasoningDefaultsModel';
import { logMalformed, requestIdOf, type JsonRecord, type SettingsEmit, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilReasoningDefaultsSettingsBridge';
const TAG = 'REASONING_DEFAULTS_SETTINGS';

type Update = {
  apply: (model: ReasoningDefaultsModel) => Promise<void>;
  isSuccessful: (model: ReasoningDefaultsModel) => boolean;
  failureMessage: string;
};

export interface ReasoningDefaultsPanelDeps {
  emit: SettingsEmit;
  model: ReasoningDefaultsModel;
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

/** Port of `SettingsShellWindowController+ReasoningDefaultsSettings.swift`. A successful change keeps the page's optimistic state; a failed one reloads and resends the saved state. */
export class ReasoningDefaultsSettingsPanel implements SettingsPanelModule {
  readonly bridges = new Set([BRIDGE]);
  private generation = 0;

  constructor(private readonly deps: ReasoningDefaultsPanelDeps) {}

  private stateEvent(type: 'init' | 'snapshot'): JsonRecord {
    const { model } = this.deps;
    return { type, ...(type === 'init' ? { protocolVersion: 1 } : {}), isLoading: model.isLoading, settings: { ...model.state } };
  }

  async handleReady(windowId: string): Promise<void> {
    const generation = ++this.generation;
    await this.deps.model.loadAllSettings();
    if (generation !== this.generation) return;
    if (this.deps.model.error !== null) {
      this.deps.emit(windowId, BRIDGE, { type: 'loadError', message: this.deps.model.error || 'Failed to load reasoning defaults settings.' });
      return;
    }
    this.deps.emit(windowId, BRIDGE, this.stateEvent('init'));
  }

  private reject(windowId: string, requestId: string, message: string): void {
    this.deps.emit(windowId, BRIDGE, this.stateEvent('snapshot'));
    this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: 'error', message });
  }

  private async perform(windowId: string, requestId: string, update: Update): Promise<void> {
    const generation = ++this.generation;
    const { model } = this.deps;
    model.error = null;
    await update.apply(model);
    const actionError = model.error;
    const succeeded = actionError === null && update.isSuccessful(model);
    if (!succeeded) {
      await model.loadAllSettings();
      if (generation === this.generation) this.deps.emit(windowId, BRIDGE, this.stateEvent('snapshot'));
      this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: 'error', message: actionError ?? update.failureMessage });
      return;
    }
    this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: 'success' });
  }

  async handleIntent(windowId: string, _handlerName: string, body: Record<string, unknown>): Promise<void> {
    const type = typeof body.type === 'string' ? body.type : '';
    const requestId = requestIdOf(body);
    const update = requestId ? this.updateFor(windowId, requestId, type, body) : undefined;
    if (!requestId || update === undefined) {
      logMalformed(TAG, type);
      return;
    }
    if (update === null) return;
    await this.perform(windowId, requestId, update);
  }

  /** The update an intent asks for; null when it was rejected here, undefined when it is malformed. */
  private updateFor(windowId: string, requestId: string, type: string, body: JsonRecord): Update | null | undefined {
    const enabled = body.enabled;
    const flag = (apply: (m: ReasoningDefaultsModel, v: boolean) => Promise<void>, read: (m: ReasoningDefaultsModel) => boolean, failureMessage: string): Update | undefined =>
      typeof enabled === 'boolean' ? { apply: (m) => apply(m, enabled), isSuccessful: (m) => read(m) === enabled, failureMessage } : undefined;

    switch (type) {
      case 'requestUpdateSelectedModel': {
        const modelId = body.modelId;
        if (typeof modelId !== 'string') return undefined;
        if (!this.deps.model.isModelAvailable(modelId)) {
          this.reject(windowId, requestId, 'That reasoning model is no longer available.');
          return null;
        }
        return { apply: (m) => m.updateSelectedModel(modelId), isSuccessful: (m) => m.state.selectedModelId === modelId, failureMessage: 'Failed to update the default reasoning model.' };
      }
      case 'requestUpdateCloseAssistantSessionOnInsert':
        return flag((m, v) => m.updateCloseAssistantSessionOnInsert(v), (m) => m.state.closeAssistantSessionOnInsert, 'Failed to update the close-on-insert setting.');
      case 'requestUpdateAssistantOutputPasteMode': {
        const mode = body.mode;
        if (!isOneOf(ASSISTANT_OUTPUT_PASTE_MODES, mode)) return undefined;
        return { apply: (m) => m.updateAssistantOutputPasteMode(mode), isSuccessful: (m) => m.state.assistantOutputPasteMode === mode, failureMessage: 'Failed to update the paste setting.' };
      }
      case 'requestUpdateUseRegionSelection':
        return flag((m, v) => m.updateUseRegionSelection(v), (m) => m.state.useRegionSelection, 'Failed to update the region-selection setting.');
      case 'requestUpdateModelUnloadDelay': {
        const seconds = body.seconds;
        if (!isInteger(seconds)) return undefined;
        if (seconds < 0 || seconds > 7200) {
          this.reject(windowId, requestId, 'The unload delay must be between Immediately and 2 hours.');
          return null;
        }
        return { apply: (m) => m.updateModelUnloadDelay(seconds), isSuccessful: (m) => m.state.modelUnloadDelaySeconds === seconds, failureMessage: 'Failed to update the model unload delay.' };
      }
      case 'requestUpdateKeepModelLoadedWhileWindowOpen':
        return flag((m, v) => m.updateKeepModelLoadedWhileWindowOpen(v), (m) => m.state.keepModelLoadedWhileWindowOpen, 'Failed to update the keep-loaded setting.');
      case 'requestUpdateAgentTaskDefaultModality': {
        const modality = body.modality;
        if (!isOneOf(AGENT_TASK_MODALITIES, modality)) return undefined;
        return { apply: (m) => m.updateAgentTaskDefaultModality(modality), isSuccessful: (m) => m.state.agentTaskDefaultModality === modality, failureMessage: 'Failed to update the Paprika default input mode.' };
      }
      case 'requestUpdateAgentTaskAutoReopenOnCompletion':
        return flag((m, v) => m.updateAgentTaskAutoReopenOnCompletion(v), (m) => m.state.agentTaskAutoReopenOnCompletion, 'Failed to update the auto-reopen setting.');
      case 'requestUpdateAgentTaskIndependenceDefault': {
        const level = body.level;
        if (!isOneOf(AGENT_TASK_INDEPENDENCE_LEVELS, level)) return undefined;
        return { apply: (m) => m.updateAgentTaskIndependenceDefault(level), isSuccessful: (m) => m.state.agentTaskIndependenceDefault === level, failureMessage: 'Failed to update the independence default.' };
      }
      case 'requestUpdateAgentTaskStopBackgroundJobsOnQuit':
        return flag((m, v) => m.updateAgentTaskStopBackgroundJobsOnQuit(v), (m) => m.state.agentTaskStopBackgroundJobsOnQuit, 'Failed to update the background jobs on quit setting.');
      case 'requestUpdateAgentTaskChainExpansion': {
        const value = body.value;
        if (!isOneOf(AGENT_TASK_CHAIN_EXPANSIONS, value)) return undefined;
        return { apply: (m) => m.updateAgentTaskChainExpansion(value), isSuccessful: (m) => m.state.agentTaskChainExpansion === value, failureMessage: 'Failed to update the turn expansion setting.' };
      }
      case 'requestUpdateAgentTaskPushToTalk':
        return flag((m, v) => m.updateAgentTaskPushToTalk(v), (m) => m.state.agentTaskPushToTalk, 'Failed to update Paprika push-to-talk.');
      case 'requestUpdateAgentTaskPushToTalkThreshold':
      case 'requestUpdateAssistantSessionPushToTalkThreshold': {
        const thresholdMs = body.thresholdMs;
        if (!isInteger(thresholdMs)) return undefined;
        if (thresholdMs < 500 || thresholdMs > 5000) {
          this.reject(windowId, requestId, 'Push-to-talk thresholds must be between 500 and 5000 milliseconds.');
          return null;
        }
        return type === 'requestUpdateAgentTaskPushToTalkThreshold'
          ? { apply: (m) => m.updateAgentTaskPushToTalkThreshold(thresholdMs), isSuccessful: (m) => m.state.agentTaskPushToTalkThreshold === thresholdMs, failureMessage: 'Failed to update the Paprika push-to-talk threshold.' }
          : { apply: (m) => m.updateAssistantSessionPushToTalkThreshold(thresholdMs), isSuccessful: (m) => m.state.assistantSessionPushToTalkThreshold === thresholdMs, failureMessage: 'Failed to update the Dill push-to-talk threshold.' };
      }
      case 'requestUpdateAssistantSessionDefaultModality': {
        const modality = body.modality;
        if (!isOneOf(ASSISTANT_SESSION_MODALITIES, modality)) return undefined;
        return { apply: (m) => m.updateAssistantSessionDefaultModality(modality), isSuccessful: (m) => m.state.assistantSessionDefaultModality === modality, failureMessage: 'Failed to update the Dill default input mode.' };
      }
      case 'requestUpdateAssistantSessionPushToTalk':
        return flag((m, v) => m.updateAssistantSessionPushToTalk(v), (m) => m.state.assistantSessionPushToTalk, 'Failed to update Dill push-to-talk.');
      case 'requestUpdateConversationDefaultConversationOnly':
        return flag((m, v) => m.updateConversationDefaultConversationOnly(v), (m) => m.state.conversationDefaultConversationOnly, 'Failed to update the Conversation only default.');
      default:
        return undefined;
    }
  }
}
