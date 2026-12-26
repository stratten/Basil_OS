import type { BackendApiClient } from '../backend/backendApiClient';
import { asArray, asRecord, bool, errorMessage, num, str, type JsonRecord } from './settingsPanelKit';

/** Port of `ReasoningModelInfo` as `ReasoningDefaultsSettingsPayloadBuilder.makeModelInfoPayload` sends it. */
export interface ReasoningDefaultsModelInfo {
  id: string;
  name: string;
  displayName: string;
  provider: string;
  isApiModel: boolean;
}

export const ASSISTANT_OUTPUT_PASTE_MODES = ['always', 'auto', 'never'] as const;
export const AGENT_TASK_MODALITIES = ['voice', 'text'] as const;
export const ASSISTANT_SESSION_MODALITIES = ['speak', 'type'] as const;
export const AGENT_TASK_INDEPENDENCE_LEVELS = ['careful', 'balanced', 'independent'] as const;
export const AGENT_TASK_CHAIN_EXPANSIONS = ['single', 'multiple'] as const;

export type AssistantOutputPasteMode = (typeof ASSISTANT_OUTPUT_PASTE_MODES)[number];
export type AgentTaskModality = (typeof AGENT_TASK_MODALITIES)[number];
export type AssistantSessionModality = (typeof ASSISTANT_SESSION_MODALITIES)[number];
export type AgentTaskIndependenceLevel = (typeof AGENT_TASK_INDEPENDENCE_LEVELS)[number];
export type AgentTaskChainExpansion = (typeof AGENT_TASK_CHAIN_EXPANSIONS)[number];

export interface ReasoningDefaultsState {
  localModels: ReasoningDefaultsModelInfo[];
  apiModels: ReasoningDefaultsModelInfo[];
  customModels: ReasoningDefaultsModelInfo[];
  selectedModelId: string;
  useApiModels: boolean;
  closeAssistantSessionOnInsert: boolean;
  assistantOutputPasteMode: AssistantOutputPasteMode;
  useRegionSelection: boolean;
  modelUnloadDelaySeconds: number;
  keepModelLoadedWhileWindowOpen: boolean;
  agentTaskDefaultModality: AgentTaskModality;
  agentTaskAutoReopenOnCompletion: boolean;
  agentTaskChainExpansion: AgentTaskChainExpansion;
  agentTaskPushToTalk: boolean;
  agentTaskPushToTalkThreshold: number;
  assistantSessionDefaultModality: AssistantSessionModality;
  assistantSessionPushToTalk: boolean;
  assistantSessionPushToTalkThreshold: number;
  conversationDefaultConversationOnly: boolean;
  agentTaskStopBackgroundJobsOnQuit: boolean;
  agentTaskIndependenceDefault: AgentTaskIndependenceLevel;
}

/** The turn expansion preference lives with the appearance settings, which the Settings host owns. */
export interface AppearanceChainExpansionStore {
  /** The saved appearance settings, or null before they have loaded. */
  savedChainExpansion(): AgentTaskChainExpansion | null;
  /** Saves the preference with every other saved appearance value unchanged, and applies it to open windows. */
  saveChainExpansion(value: AgentTaskChainExpansion): Promise<void>;
}

/** The `ReasoningSettingsModel` fields `/settings/models` round-trips, in snake case. */
const MODEL_SETTINGS_KEYS = [
  'persistence_duration',
  'keep_loaded_while_window_open',
  'vision_model',
  'language_model',
  'reasoning_model',
  'transcription_model',
  'use_api_models',
  'close_assistant_session_on_insert',
  'assistant_output_paste_mode',
  'use_region_selection',
] as const;

function oneOf<T extends string>(values: readonly T[], value: unknown, fallback: T): T {
  return typeof value === 'string' && (values as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function compareStrings(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Decodes `/settings/models` the way the Swift `ReasoningSettingsModel` does, which requires every field but the keep-loaded flag. */
export function parseReasoningModelSettings(raw: unknown): JsonRecord {
  const settings = asRecord(asRecord(raw).settings);
  const required: Array<[string, string]> = [
    ['persistence_duration', 'number'],
    ['vision_model', 'string'],
    ['language_model', 'string'],
    ['reasoning_model', 'string'],
    ['transcription_model', 'string'],
    ['use_api_models', 'boolean'],
    ['close_assistant_session_on_insert', 'boolean'],
    ['use_region_selection', 'boolean'],
  ];
  for (const [key, kind] of required) {
    if (typeof settings[key] !== kind) throw new Error(`The model settings are missing "${key}".`);
  }
  if (!isOneOf(ASSISTANT_OUTPUT_PASTE_MODES, settings.assistant_output_paste_mode)) throw new Error('The model settings are missing "assistant_output_paste_mode".');
  const decoded: JsonRecord = {};
  for (const key of MODEL_SETTINGS_KEYS) {
    if (key === 'keep_loaded_while_window_open' && typeof settings[key] !== 'boolean') continue;
    decoded[key] = settings[key];
  }
  return decoded;
}

/** Local reasoning models from `/models/installed`, sorted by name; the provider is the model type. */
export function parseLocalReasoningModels(raw: unknown): ReasoningDefaultsModelInfo[] {
  const models: ReasoningDefaultsModelInfo[] = [];
  for (const [modelType, typeInfo] of Object.entries(asRecord(raw))) {
    for (const variant of Object.values(asRecord(asRecord(typeInfo).variants))) {
      const entry = asRecord(variant);
      const modelId = entry.model_id ?? entry.modelId;
      if (typeof modelId !== 'string' || typeof entry.name !== 'string') continue;
      if (entry.valid === true && asArray(entry.capabilities).includes('reasoning')) {
        models.push({ id: modelId, name: entry.name, displayName: entry.name, provider: modelType, isApiModel: false });
      }
    }
  }
  return models.sort((left, right) => compareStrings(left.name, right.name));
}

/** API models from `/settings/api_models/reasoning`, split into custom and provider models; local entries the endpoint also lists are skipped. */
export function parseApiReasoningModelGroups(raw: unknown): { apiModels: ReasoningDefaultsModelInfo[]; customModels: ReasoningDefaultsModelInfo[] } {
  const apiModels: ReasoningDefaultsModelInfo[] = [];
  const customModels: ReasoningDefaultsModelInfo[] = [];
  for (const item of asArray(asRecord(raw).models)) {
    const entry = asRecord(item);
    const displayName = entry.display_name ?? entry.displayName;
    const isApiModel = entry.is_api_model ?? entry.isApiModel;
    if (typeof entry.id !== 'string' || typeof entry.name !== 'string' || typeof displayName !== 'string' || typeof entry.provider !== 'string' || typeof isApiModel !== 'boolean') continue;
    if (!isApiModel) continue;
    const model = { id: entry.id, name: entry.name, displayName, provider: entry.provider, isApiModel: true };
    (entry.provider === 'custom' ? customModels : apiModels).push(model);
  }
  return { apiModels, customModels };
}

/** Keeps the saved selection when it is offered, otherwise falls back the way `loadReasoningModels` does. */
export function resolveSelectedModelId(saved: string, useApiModels: boolean, local: readonly ReasoningDefaultsModelInfo[], api: readonly ReasoningDefaultsModelInfo[], custom: readonly ReasoningDefaultsModelInfo[]): string {
  const offered = local.some((m) => m.id === saved) || (useApiModels && (api.some((m) => m.id === saved) || custom.some((m) => m.id === saved)));
  if (offered) return saved;
  if (useApiModels && api.length > 0) return api[0].id;
  if (useApiModels && custom.length > 0) return custom[0].id;
  return local[0]?.id ?? '';
}

export function defaultReasoningDefaultsState(): ReasoningDefaultsState {
  return {
    localModels: [],
    apiModels: [],
    customModels: [],
    selectedModelId: '',
    useApiModels: false,
    closeAssistantSessionOnInsert: false,
    assistantOutputPasteMode: 'always',
    useRegionSelection: false,
    modelUnloadDelaySeconds: 300,
    keepModelLoadedWhileWindowOpen: true,
    agentTaskDefaultModality: 'voice',
    agentTaskAutoReopenOnCompletion: true,
    agentTaskChainExpansion: 'single',
    agentTaskPushToTalk: false,
    agentTaskPushToTalkThreshold: 750,
    assistantSessionDefaultModality: 'speak',
    assistantSessionPushToTalk: false,
    assistantSessionPushToTalkThreshold: 750,
    conversationDefaultConversationOnly: false,
    agentTaskStopBackgroundJobsOnQuit: false,
    agentTaskIndependenceDefault: 'balanced',
  };
}

/** Port of `ReasoningSettingsViewModel`'s reasoning-defaults half. Each action records its failure in `error`, as the Swift view model does. */
export class ReasoningDefaultsModel {
  state: ReasoningDefaultsState = defaultReasoningDefaultsState();
  isLoading = true;
  error: string | null = null;

  constructor(private readonly api: BackendApiClient, private readonly appearance: AppearanceChainExpansionStore) {}

  async loadAllSettings(): Promise<void> {
    this.isLoading = true;
    this.error = null;
    await this.loadReasoningModels();
    await this.loadAssistantSessionSettings();
    await this.loadAgentTaskSettings();
    await this.loadAgentTaskChainExpansion();
    await this.loadConversationSettings();
    this.isLoading = false;
  }

  async loadReasoningModels(): Promise<void> {
    this.isLoading = true;
    this.error = null;
    try {
      const local = parseLocalReasoningModels(await this.api.getJson<unknown>('/models/installed'));
      const { apiModels, customModels } = parseApiReasoningModelGroups(await this.api.getJson<unknown>('/settings/api_models/reasoning'));
      const settings = await this.loadModelSettings();
      const useApiModels = settings.use_api_models as boolean;
      this.state = {
        ...this.state,
        closeAssistantSessionOnInsert: settings.close_assistant_session_on_insert as boolean,
        assistantOutputPasteMode: settings.assistant_output_paste_mode as AssistantOutputPasteMode,
        useRegionSelection: settings.use_region_selection as boolean,
        modelUnloadDelaySeconds: settings.persistence_duration as number,
        keepModelLoadedWhileWindowOpen: bool(settings.keep_loaded_while_window_open, true),
        localModels: local,
        apiModels,
        customModels,
        useApiModels,
        selectedModelId: resolveSelectedModelId(settings.reasoning_model as string, useApiModels, local, apiModels, customModels),
      };
    } catch (error) {
      this.error = `Failed to load models: ${errorMessage(error, 'The request failed.')}`;
    }
    this.isLoading = false;
  }

  private async loadAssistantSessionSettings(): Promise<void> {
    try {
      const settings = asRecord(asRecord(await this.api.getJson<unknown>('/settings/assistant-session')).settings);
      this.state = {
        ...this.state,
        assistantSessionPushToTalk: bool(settings.enable_push_to_talk),
        assistantSessionPushToTalkThreshold: num(settings.push_to_talk_threshold_ms, 750),
        assistantSessionDefaultModality: oneOf(ASSISTANT_SESSION_MODALITIES, str(settings.default_input_modality).toLowerCase(), 'speak'),
      };
    } catch (error) {
      this.error = `Failed to load Dill settings: ${errorMessage(error, 'The request failed.')}`;
    }
  }

  private async loadAgentTaskSettings(): Promise<void> {
    try {
      const settings = asRecord(asRecord(await this.api.getJson<unknown>('/settings/agent-task')).settings);
      this.state = {
        ...this.state,
        agentTaskPushToTalk: bool(settings.enable_push_to_talk),
        agentTaskPushToTalkThreshold: num(settings.push_to_talk_threshold_ms, 750),
        agentTaskDefaultModality: oneOf(AGENT_TASK_MODALITIES, str(settings.default_input_modality).toLowerCase(), 'voice'),
        agentTaskAutoReopenOnCompletion: bool(settings.auto_reopen_on_completion, true),
        agentTaskStopBackgroundJobsOnQuit: bool(settings.stop_background_jobs_on_quit),
        agentTaskIndependenceDefault: oneOf(AGENT_TASK_INDEPENDENCE_LEVELS, str(settings.independence_default).toLowerCase(), 'balanced'),
      };
    } catch (error) {
      this.error = `Failed to load Paprika settings: ${errorMessage(error, 'The request failed.')}`;
    }
  }

  /** Reads the preference straight from the backend so an unsaved Appearance draft is not disturbed. */
  private async loadAgentTaskChainExpansion(): Promise<void> {
    try {
      const settings = asRecord(asRecord(await this.api.getJson<unknown>('/settings/appearance')).settings);
      this.state = { ...this.state, agentTaskChainExpansion: oneOf(AGENT_TASK_CHAIN_EXPANSIONS, settings.agent_task_chain_expansion, 'single') };
    } catch (error) {
      this.error = `Failed to load the Paprika turn expansion setting: ${errorMessage(error, 'The request failed.')}`;
    }
  }

  private async loadConversationSettings(): Promise<void> {
    try {
      const settings = asRecord(asRecord(await this.api.getJson<unknown>('/settings/conversation-widget')).settings);
      this.state = { ...this.state, conversationDefaultConversationOnly: bool(settings.default_conversation_only) };
    } catch {
      // Non-fatal in Swift too: the rest of the tab still loads.
    }
  }

  private async loadModelSettings(): Promise<JsonRecord> {
    return parseReasoningModelSettings(await this.api.getJson<unknown>('/settings/models'));
  }

  /** Re-reads `/settings/models`, changes one field, and saves the whole model, as every Swift model-settings update does. */
  private async updateModelSetting(key: (typeof MODEL_SETTINGS_KEYS)[number], value: unknown, failurePrefix: string): Promise<boolean> {
    try {
      const settings = await this.loadModelSettings();
      settings[key] = value;
      await this.api.putJson('/settings/models', settings);
      return true;
    } catch (error) {
      this.error = `${failurePrefix}: ${errorMessage(error, 'The request failed.')}`;
      return false;
    }
  }

  async updateSelectedModel(modelId: string): Promise<void> {
    try {
      const settings = await this.loadModelSettings();
      settings.reasoning_model = modelId;
      await this.api.putJson('/settings/models', settings);
      const verification = await this.loadModelSettings();
      if (verification.reasoning_model === modelId) this.state = { ...this.state, selectedModelId: modelId };
      else this.error = 'The reasoning model was not updated.';
    } catch (error) {
      this.error = `Failed to update the reasoning model: ${errorMessage(error, 'The request failed.')}`;
    }
  }

  async updateCloseAssistantSessionOnInsert(value: boolean): Promise<void> {
    if (await this.updateModelSetting('close_assistant_session_on_insert', value, 'Failed to update the close-on-insert setting')) this.state = { ...this.state, closeAssistantSessionOnInsert: value };
  }

  async updateAssistantOutputPasteMode(mode: AssistantOutputPasteMode): Promise<void> {
    if (await this.updateModelSetting('assistant_output_paste_mode', mode, 'Failed to update the paste setting')) this.state = { ...this.state, assistantOutputPasteMode: mode };
  }

  async updateUseRegionSelection(value: boolean): Promise<void> {
    if (await this.updateModelSetting('use_region_selection', value, 'Failed to update the region-selection setting')) this.state = { ...this.state, useRegionSelection: value };
  }

  async updateModelUnloadDelay(seconds: number): Promise<void> {
    if (await this.updateModelSetting('persistence_duration', seconds, 'Failed to update the model unload delay')) this.state = { ...this.state, modelUnloadDelaySeconds: seconds };
  }

  async updateKeepModelLoadedWhileWindowOpen(value: boolean): Promise<void> {
    if (await this.updateModelSetting('keep_loaded_while_window_open', value, 'Failed to update the keep-loaded setting')) this.state = { ...this.state, keepModelLoadedWhileWindowOpen: value };
  }

  /** `PUT /settings/agent-task` with only the changed field, so two quick changes cannot revert each other. */
  private async updateAgentTask(patch: JsonRecord, failurePrefix: string): Promise<boolean> {
    try {
      await this.api.putJson('/settings/agent-task', patch);
      return true;
    } catch (error) {
      this.error = `${failurePrefix}: ${errorMessage(error, 'The request failed.')}`;
      return false;
    }
  }

  async updateAgentTaskPushToTalk(enabled: boolean): Promise<void> {
    if (await this.updateAgentTask({ enable_push_to_talk: enabled }, 'Failed to update Paprika push-to-talk')) this.state = { ...this.state, agentTaskPushToTalk: enabled };
  }

  async updateAgentTaskPushToTalkThreshold(thresholdMs: number): Promise<void> {
    if (await this.updateAgentTask({ push_to_talk_threshold_ms: thresholdMs }, 'Failed to update the Paprika push-to-talk threshold')) this.state = { ...this.state, agentTaskPushToTalkThreshold: thresholdMs };
  }

  async updateAgentTaskDefaultModality(modality: AgentTaskModality): Promise<void> {
    if (await this.updateAgentTask({ default_input_modality: modality }, 'Failed to update the Paprika default input mode')) this.state = { ...this.state, agentTaskDefaultModality: modality };
  }

  async updateAgentTaskAutoReopenOnCompletion(enabled: boolean): Promise<void> {
    if (await this.updateAgentTask({ auto_reopen_on_completion: enabled }, 'Failed to update the auto-reopen setting')) this.state = { ...this.state, agentTaskAutoReopenOnCompletion: enabled };
  }

  async updateAgentTaskStopBackgroundJobsOnQuit(enabled: boolean): Promise<void> {
    if (await this.updateAgentTask({ stop_background_jobs_on_quit: enabled }, 'Failed to update the background jobs on quit setting')) this.state = { ...this.state, agentTaskStopBackgroundJobsOnQuit: enabled };
  }

  async updateAgentTaskIndependenceDefault(level: AgentTaskIndependenceLevel): Promise<void> {
    if (await this.updateAgentTask({ independence_default: level }, 'Failed to update the independence default')) this.state = { ...this.state, agentTaskIndependenceDefault: level };
  }

  async updateAgentTaskChainExpansion(value: AgentTaskChainExpansion): Promise<void> {
    if (this.appearance.savedChainExpansion() === null) {
      this.error = 'Appearance settings have not loaded yet. Try again in a moment.';
      return;
    }
    try {
      await this.appearance.saveChainExpansion(value);
      this.state = { ...this.state, agentTaskChainExpansion: value };
    } catch (error) {
      this.error = `Failed to update the turn expansion setting: ${errorMessage(error, 'The request failed.')}`;
    }
  }

  private async updateAssistantSession(patch: JsonRecord, failurePrefix: string): Promise<boolean> {
    try {
      await this.api.putJson('/settings/assistant-session', patch);
      return true;
    } catch (error) {
      this.error = `${failurePrefix}: ${errorMessage(error, 'The request failed.')}`;
      return false;
    }
  }

  async updateAssistantSessionPushToTalk(enabled: boolean): Promise<void> {
    if (await this.updateAssistantSession({ enable_push_to_talk: enabled }, 'Failed to update Dill push-to-talk')) this.state = { ...this.state, assistantSessionPushToTalk: enabled };
  }

  async updateAssistantSessionPushToTalkThreshold(thresholdMs: number): Promise<void> {
    if (await this.updateAssistantSession({ push_to_talk_threshold_ms: thresholdMs }, 'Failed to update the Dill push-to-talk threshold')) this.state = { ...this.state, assistantSessionPushToTalkThreshold: thresholdMs };
  }

  async updateAssistantSessionDefaultModality(modality: AssistantSessionModality): Promise<void> {
    if (await this.updateAssistantSession({ default_input_modality: modality }, 'Failed to update the Dill default input mode')) this.state = { ...this.state, assistantSessionDefaultModality: modality };
  }

  async updateConversationDefaultConversationOnly(enabled: boolean): Promise<void> {
    try {
      await this.api.putJson('/settings/conversation-widget', { default_conversation_only: enabled });
      this.state = { ...this.state, conversationDefaultConversationOnly: enabled };
    } catch (error) {
      this.error = `Failed to update the Conversation only default: ${errorMessage(error, 'The request failed.')}`;
    }
  }

  /** Whether the picker may select `modelId`: a local model, or an API or custom model while API models are on. */
  isModelAvailable(modelId: string): boolean {
    const { localModels, apiModels, customModels, useApiModels } = this.state;
    return localModels.some((m) => m.id === modelId) || (useApiModels && [...apiModels, ...customModels].some((m) => m.id === modelId));
  }
}
