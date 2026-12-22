import { asArray, asRecord, attempt, bool, logMalformed, num, requestIdOf, str, intentResult, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const TRANSCRIPTION_BRIDGE = 'basilTranscriptionSettingsBridge';
const AUTOMATION_BRIDGE = 'basilMeetingAutomationSettingsBridge';
const SAVE_FAILED = 'Failed to save the setting.';

/** `TranscriptionModelUnloadDelay.allCases`. */
export const UNLOAD_DELAY_OPTIONS: ReadonlyArray<{ seconds: number; label: string }> = [
  { seconds: 0, label: 'Immediately' },
  { seconds: 5, label: '5 seconds' },
  { seconds: 30, label: '30 seconds' },
  { seconds: 60, label: '1 minute' },
  { seconds: 120, label: '2 minutes' },
  { seconds: 300, label: '5 minutes' },
  { seconds: 600, label: '10 minutes' },
  { seconds: 1800, label: '30 minutes' },
  { seconds: 3600, label: '1 hour' },
];

/** The six checkbox options for `autoAnalyzeModes`, excluding the free-form custom mode configured by custom instructions. */
export const ANALYSIS_MODE_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'action_items', label: 'Action Items' },
  { id: 'suggested_actions', label: 'To-Do Suggestions' },
  { id: 'summary', label: 'Summary' },
  { id: 'decisions', label: 'Key Decisions' },
  { id: 'questions', label: 'Questions & Answers' },
  { id: 'sentiment', label: 'Sentiment Analysis' },
];

interface ModelOption {
  id: string;
  displayName: string;
  isApiModel: boolean;
  provider: string | null;
}

interface TextReplacement {
  source: string;
  replacement: string;
}

/** `TranscriptionSettingsViewModel`'s state. */
export interface TranscriptionState {
  selectedModel: string;
  unloadDelaySeconds: number;
  autoPaste: boolean;
  autoCloseOnPaste: boolean;
  language: string;
  enablePushToTalk: boolean;
  pushToTalkThresholdMs: number;
  autoRetranscribeOnStop: boolean;
  autoRetranscribeDuringRecording: boolean;
  retranscribeWindowMinutes: number;
  autoAnalyzeOnComplete: boolean;
  autoAnalyzeModes: string[];
  autoAnalyzeCustomInstructions: string;
  autoAnalyzeTiming: string;
  liveTranscriptionByDefault: boolean;
  textReplacements: TextReplacement[];
  startMeetingDetectionAtStartup: boolean;
  apiModels: ModelOption[];
  localModels: ModelOption[];
}

export function defaultTranscriptionState(): TranscriptionState {
  return {
    selectedModel: '',
    unloadDelaySeconds: 60,
    autoPaste: false,
    autoCloseOnPaste: false,
    language: 'en',
    enablePushToTalk: false,
    pushToTalkThresholdMs: 750,
    autoRetranscribeOnStop: false,
    autoRetranscribeDuringRecording: false,
    retranscribeWindowMinutes: 10,
    autoAnalyzeOnComplete: false,
    autoAnalyzeModes: [],
    autoAnalyzeCustomInstructions: '',
    autoAnalyzeTiming: 'after',
    liveTranscriptionByDefault: true,
    textReplacements: [],
    startMeetingDetectionAtStartup: false,
    apiModels: [],
    localModels: [],
  };
}

function parseReplacements(value: unknown): TextReplacement[] {
  return asArray(value)
    .map(asRecord)
    .filter((rule) => typeof rule.source === 'string' && typeof rule.replacement === 'string')
    .map((rule) => ({ source: rule.source as string, replacement: rule.replacement as string }));
}

/** `applyTranscriptionSettings`. */
export function applyServerTranscriptionSettings(state: TranscriptionState, settings: JsonRecord): void {
  if (UNLOAD_DELAY_OPTIONS.some((option) => option.seconds === settings.model_unload_delay)) state.unloadDelaySeconds = settings.model_unload_delay as number;
  state.autoPaste = bool(settings.auto_paste);
  state.autoCloseOnPaste = bool(settings.auto_close_on_paste);
  state.language = str(settings.language, 'en');
  state.selectedModel = str(settings.selected_model);
  state.enablePushToTalk = bool(settings.enable_push_to_talk);
  state.pushToTalkThresholdMs = num(settings.push_to_talk_threshold_ms, 750);
  state.autoRetranscribeOnStop = bool(settings.auto_retranscribe_on_stop);
  state.autoRetranscribeDuringRecording = bool(settings.auto_retranscribe_during_recording);
  state.retranscribeWindowMinutes = Math.round(num(settings.retranscribe_window_seconds, 600) / 60);
  state.autoAnalyzeOnComplete = bool(settings.auto_analyze_on_complete);
  state.autoAnalyzeModes = asArray(settings.auto_analyze_modes).filter((mode): mode is string => typeof mode === 'string');
  state.autoAnalyzeCustomInstructions = str(settings.auto_analyze_custom_instructions);
  state.autoAnalyzeTiming = str(settings.auto_analyze_timing, 'after');
  state.liveTranscriptionByDefault = bool(settings.live_transcription_by_default, true);
  state.textReplacements = parseReplacements(settings.text_replacements);
}

/** `localTranscriptionSettingsSnapshot` in the server's keys. */
function localSnapshot(state: TranscriptionState): JsonRecord {
  return {
    model_unload_delay: state.unloadDelaySeconds,
    auto_paste: state.autoPaste,
    auto_close_on_paste: state.autoCloseOnPaste,
    language: state.language,
    selected_model: state.selectedModel,
    widget_size: null,
    widget_position: null,
    is_widget_minimized: false,
    enable_push_to_talk: state.enablePushToTalk,
    push_to_talk_threshold_ms: state.pushToTalkThresholdMs,
    auto_retranscribe_on_stop: state.autoRetranscribeOnStop,
    auto_retranscribe_during_recording: state.autoRetranscribeDuringRecording,
    retranscribe_window_seconds: state.retranscribeWindowMinutes * 60,
    auto_analyze_on_complete: state.autoAnalyzeOnComplete,
    auto_analyze_modes: [...state.autoAnalyzeModes],
    auto_analyze_custom_instructions: state.autoAnalyzeCustomInstructions,
    auto_analyze_timing: state.autoAnalyzeTiming,
    live_transcription_by_default: state.liveTranscriptionByDefault,
    text_replacements: state.textReplacements.map((rule) => ({ ...rule })),
  };
}

const WIDGET_KEYS = ['widget_size', 'widget_position', 'is_widget_minimized'] as const;
const AUTOMATION_KEYS = [
  'enable_push_to_talk',
  'push_to_talk_threshold_ms',
  'auto_retranscribe_on_stop',
  'auto_retranscribe_during_recording',
  'retranscribe_window_seconds',
  'auto_analyze_on_complete',
  'auto_analyze_modes',
  'auto_analyze_custom_instructions',
  'auto_analyze_timing',
  'live_transcription_by_default',
  'text_replacements',
] as const;

/** `settingsBaseForPersist`: local behavior values with the server's widget geometry and automation fields. */
export function settingsBaseForPersist(state: TranscriptionState, server: JsonRecord | null): JsonRecord {
  const local = localSnapshot(state);
  if (!server) return local;
  for (const key of [...WIDGET_KEYS, ...AUTOMATION_KEYS]) if (key in server) local[key] = server[key];
  return local;
}

/** `localWithServerWidget`: every local value; only widget geometry comes from the server. */
export function localWithServerWidget(state: TranscriptionState, server: JsonRecord | null): JsonRecord {
  const local = localSnapshot(state);
  if (!server) return local;
  for (const key of WIDGET_KEYS) if (key in server) local[key] = server[key];
  return local;
}

export interface TranscriptionPanelsDeps extends SettingsPanelDeps {
  onMeetingDetectionSettingsChanged(): void;
}

/** The Transcription and Meeting Automation sub-tabs, which share `TranscriptionSettingsViewModel`. */
export class TranscriptionSettingsPanels implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([TRANSCRIPTION_BRIDGE, AUTOMATION_BRIDGE]);
  readonly state = defaultTranscriptionState();
  private loadGeneration: Record<string, number> = {};

  constructor(private readonly deps: TranscriptionPanelsDeps) {}

  async handleReady(windowId: string, handlerName: string): Promise<void> {
    const generation = (this.loadGeneration[handlerName] = (this.loadGeneration[handlerName] ?? 0) + 1);
    const didLoad = await this.loadSettings();
    if (handlerName === TRANSCRIPTION_BRIDGE) await this.loadModels();
    if (generation !== this.loadGeneration[handlerName]) return;
    if (!didLoad) {
      this.deps.emit(windowId, handlerName, { type: 'loadError', message: handlerName === TRANSCRIPTION_BRIDGE ? 'Failed to load Transcription settings.' : 'Failed to load Meeting Automation settings.' });
      return;
    }
    const event = this.stateEvent(handlerName, 'init');
    event.protocolVersion = 1;
    if (handlerName === TRANSCRIPTION_BRIDGE) event.unloadDelayOptions = UNLOAD_DELAY_OPTIONS.map((option) => ({ ...option }));
    else event.analysisModes = ANALYSIS_MODE_OPTIONS.map((option) => ({ ...option }));
    this.deps.emit(windowId, handlerName, event);
  }

  async handleIntent(windowId: string, handlerName: string, body: JsonRecord): Promise<void> {
    const type = str(body.type);
    const requestId = requestIdOf(body);
    const apply = this.resolveIntent(handlerName, type, body);
    if (!requestId || !apply) {
      logMalformed(handlerName === TRANSCRIPTION_BRIDGE ? 'TRANSCRIPTION_SETTINGS' : 'MEETING_AUTOMATION_SETTINGS', type);
      return;
    }
    const succeeded = await apply();
    this.deps.emit(windowId, handlerName, this.stateEvent(handlerName, 'snapshot'));
    this.deps.emit(windowId, handlerName, intentResult(requestId, succeeded, SAVE_FAILED));
  }

  private resolveIntent(handlerName: string, type: string, body: JsonRecord): (() => Promise<boolean>) | null {
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : null;
    if (handlerName === TRANSCRIPTION_BRIDGE) {
      switch (type) {
        case 'requestUpdateSelectedModel':
          return typeof body.modelId === 'string' ? () => this.updateSelectedModel(body.modelId as string) : null;
        case 'requestUpdateUnloadDelay': {
          if (typeof body.seconds !== 'number') return null;
          const seconds = Math.trunc(body.seconds);
          return () => (UNLOAD_DELAY_OPTIONS.some((option) => option.seconds === seconds) ? this.updateBehavior({ unloadDelaySeconds: seconds }) : Promise.resolve(false));
        }
        case 'requestUpdateAutoPaste':
          return enabled === null ? null : () => this.updateBehavior({ autoPaste: enabled });
        case 'requestUpdateAutoCloseOnPaste':
          return enabled === null ? null : () => this.updateBehavior({ autoCloseOnPaste: enabled });
        case 'requestUpdateMeetingDetectionStartup':
          return enabled === null ? null : () => this.updateMeetingDetectionStartup(enabled);
        case 'requestUpdatePushToTalk':
          return enabled === null ? null : () => this.updateBehavior({ enablePushToTalk: enabled }, { enable_push_to_talk: enabled });
        case 'requestUpdatePushToTalkThreshold': {
          if (typeof body.thresholdMs !== 'number') return null;
          const clamped = Math.min(5000, Math.max(500, Math.trunc(body.thresholdMs)));
          return () => this.updateBehavior({ pushToTalkThresholdMs: clamped }, { push_to_talk_threshold_ms: clamped });
        }
        case 'requestUpdateTextReplacements': {
          if (!Array.isArray(body.rules)) return null;
          const rules = parseReplacements(body.rules);
          if (rules.length !== body.rules.length) return null;
          return () => this.updateAutomation({ textReplacements: rules }, true);
        }
        default:
          return null;
      }
    }
    switch (type) {
      case 'requestUpdateAutoRetranscribeOnStop':
        return enabled === null ? null : () => this.updateAutomation({ autoRetranscribeOnStop: enabled });
      case 'requestUpdateAutoRetranscribeDuringRecording':
        return enabled === null ? null : () => this.updateAutomation({ autoRetranscribeDuringRecording: enabled });
      case 'requestUpdateRetranscribeWindowMinutes':
        return typeof body.minutes === 'number' ? () => this.updateAutomation({ retranscribeWindowMinutes: Math.max(1, Math.trunc(body.minutes as number)) }) : null;
      case 'requestUpdateAutoAnalyzeOnComplete':
        return enabled === null ? null : () => this.updateAutomation({ autoAnalyzeOnComplete: enabled });
      case 'requestUpdateAutoAnalyzeMode': {
        if (typeof body.mode !== 'string' || typeof body.isOn !== 'boolean') return null;
        const mode = body.mode;
        const isOn = body.isOn;
        return () => {
          const modes = this.state.autoAnalyzeModes.filter((existing) => existing !== mode);
          return this.updateAutomation({ autoAnalyzeModes: isOn ? (this.state.autoAnalyzeModes.includes(mode) ? [...this.state.autoAnalyzeModes] : [...this.state.autoAnalyzeModes, mode]) : modes });
        };
      }
      case 'requestUpdateAutoAnalyzeCustomInstructions':
        return typeof body.text === 'string' ? () => this.updateAutomation({ autoAnalyzeCustomInstructions: body.text as string }) : null;
      case 'requestUpdateAutoAnalyzeTiming':
        return typeof body.timing === 'string' && body.timing ? () => this.updateAutomation({ autoAnalyzeTiming: body.timing as string }) : null;
      case 'requestUpdateLiveTranscriptionByDefault':
        return enabled === null ? null : () => this.updateAutomation({ liveTranscriptionByDefault: enabled }, true);
      default:
        return null;
    }
  }

  private stateEvent(handlerName: string, type: 'init' | 'snapshot'): JsonRecord {
    const s = this.state;
    if (handlerName === TRANSCRIPTION_BRIDGE) {
      return {
        type,
        settings: {
          selectedModel: s.selectedModel,
          apiModels: s.apiModels.map((model) => ({ ...model })),
          localModels: s.localModels.map((model) => ({ ...model })),
          unloadDelaySeconds: s.unloadDelaySeconds,
          autoPasteTranscription: s.autoPaste,
          autoCloseOnPaste: s.autoCloseOnPaste,
          startMeetingDetectionAtStartup: s.startMeetingDetectionAtStartup,
          enablePushToTalk: s.enablePushToTalk,
          pushToTalkThresholdMs: s.pushToTalkThresholdMs,
          textReplacements: s.textReplacements.map((rule) => ({ ...rule })),
        },
      };
    }
    return {
      type,
      settings: {
        autoRetranscribeOnStop: s.autoRetranscribeOnStop,
        autoRetranscribeDuringRecording: s.autoRetranscribeDuringRecording,
        retranscribeWindowMinutes: s.retranscribeWindowMinutes,
        autoAnalyzeOnComplete: s.autoAnalyzeOnComplete,
        autoAnalyzeModes: [...s.autoAnalyzeModes],
        autoAnalyzeCustomInstructions: s.autoAnalyzeCustomInstructions,
        autoAnalyzeTiming: s.autoAnalyzeTiming,
        liveTranscriptionByDefault: s.liveTranscriptionByDefault,
      },
    };
  }

  /** `loadSettings`, including the meeting-detection startup flag read independently. */
  async loadSettings(): Promise<boolean> {
    const response = await attempt(() => this.deps.api.getJson<{ settings?: unknown }>('/settings/transcription'));
    const didLoad = response !== null && typeof response.settings === 'object' && response.settings !== null;
    if (didLoad) applyServerTranscriptionSettings(this.state, asRecord(response.settings));
    const detection = await attempt(() => this.deps.api.getJson<{ settings?: unknown }>('/settings/meeting-detection'));
    if (detection) this.state.startMeetingDetectionAtStartup = bool(asRecord(detection.settings).start_at_startup, this.state.startMeetingDetectionAtStartup);
    return didLoad;
  }

  /** `loadModels`: valid installed local transcription models sorted by name, then the enabled API models. */
  async loadModels(): Promise<void> {
    const local: ModelOption[] = [];
    const installed = asRecord(await attempt(() => this.deps.api.getJson<unknown>('/models/installed')));
    for (const modelType of Object.values(installed)) {
      for (const variant of Object.values(asRecord(asRecord(modelType).variants))) {
        const v = asRecord(variant);
        if (v.valid === true && typeof v.name === 'string' && asArray(v.capabilities).includes('transcription')) {
          local.push({ id: v.name, displayName: v.name, isApiModel: false, provider: null });
        }
      }
    }
    const api: ModelOption[] = [];
    const apiResponse = asRecord(await attempt(() => this.deps.api.getJson<unknown>('/settings/api_models/transcription')));
    if (apiResponse.api_transcription_models_enabled === true) {
      for (const model of asArray(apiResponse.models).map(asRecord)) {
        if (typeof model.id !== 'string') continue;
        api.push({ id: model.id, displayName: str(model.display_name, str(model.displayName, str(model.name, model.id))), isApiModel: true, provider: typeof model.provider === 'string' ? model.provider : null });
      }
    }
    this.state.localModels = local.sort((a, b) => (a.displayName < b.displayName ? -1 : a.displayName > b.displayName ? 1 : 0));
    this.state.apiModels = api;
    const all = [...local.map((model) => model.id).sort(), ...api.map((model) => model.id)];
    if (all.length > 0 && !this.state.selectedModel) this.state.selectedModel = all[0];
    const models = await attempt(() => this.deps.api.getJson<{ settings?: unknown }>('/settings/models'));
    const transcriptionModel = asRecord(models?.settings).transcription_model;
    if (typeof transcriptionModel === 'string') this.state.selectedModel = transcriptionModel;
  }

  private async fetchServer(): Promise<JsonRecord | null> {
    const response = await attempt(() => this.deps.api.getJson<{ settings?: unknown }>('/settings/transcription'));
    return response && response.settings && typeof response.settings === 'object' ? asRecord(response.settings) : null;
  }

  private async put(settings: JsonRecord): Promise<boolean> {
    return (await attempt(() => this.deps.api.putJson('/settings/transcription', settings))) !== null;
  }

  /** The behavior toggles: the local value replaces the server's, rolled back when the save fails. `override` carries a field that `settingsBaseForPersist` would otherwise take from the server. */
  private async updateBehavior(change: Partial<TranscriptionState>, override: JsonRecord = {}): Promise<boolean> {
    const previous = { ...this.state };
    Object.assign(this.state, change);
    const server = await this.fetchServer();
    const succeeded = await this.put({ ...settingsBaseForPersist(this.state, server), ...override });
    if (!succeeded) Object.assign(this.state, pick(previous, Object.keys(change) as Array<keyof TranscriptionState>));
    return succeeded;
  }

  /** `persistAutomationSettings`. Only some automation setters roll back on failure, as in the view model. */
  private async updateAutomation(change: Partial<TranscriptionState>, rollBack = false): Promise<boolean> {
    const previous = { ...this.state };
    Object.assign(this.state, change);
    const server = await this.fetchServer();
    const succeeded = await this.put(localWithServerWidget(this.state, server));
    if (!succeeded && rollBack) Object.assign(this.state, pick(previous, Object.keys(change) as Array<keyof TranscriptionState>));
    return succeeded;
  }

  private async updateSelectedModel(model: string): Promise<boolean> {
    const succeeded = await this.updateBehavior({ selectedModel: model });
    if (!succeeded) return false;
    const models = await attempt(() => this.deps.api.getJson<{ settings?: unknown }>('/settings/models'));
    const s = asRecord(models?.settings);
    if (typeof s.persistence_duration === 'number' && typeof s.vision_model === 'string' && typeof s.language_model === 'string' && typeof s.reasoning_model === 'string') {
      await attempt(() =>
        this.deps.api.putJson('/settings/models', {
          persistence_duration: s.persistence_duration,
          vision_model: s.vision_model,
          language_model: s.language_model,
          reasoning_model: s.reasoning_model,
          transcription_model: model,
        }),
      );
    }
    return true;
  }

  /** Turning the startup flag on also enables Meeting Detection, without starting it now; turning it off clears only the flag. */
  private async updateMeetingDetectionStartup(enabled: boolean): Promise<boolean> {
    const previous = this.state.startMeetingDetectionAtStartup;
    this.state.startMeetingDetectionAtStartup = enabled;
    const update = enabled ? { enabled: true, start_at_startup: true } : { start_at_startup: false };
    if ((await attempt(() => this.deps.api.putJson('/settings/meeting-detection', update))) === null) {
      this.state.startMeetingDetectionAtStartup = previous;
      return false;
    }
    this.deps.onMeetingDetectionSettingsChanged();
    return true;
  }
}

function pick<T extends object>(source: T, keys: Array<keyof T>): Partial<T> {
  const result: Partial<T> = {};
  for (const key of keys) result[key] = source[key];
  return result;
}
