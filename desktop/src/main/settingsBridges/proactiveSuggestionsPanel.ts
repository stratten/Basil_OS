import { fetchReasoningModelChoices, type ReasoningModelChoice } from './activityCapturePanel';
import { asArray, asRecord, bool, errorMessage, logMalformed, num, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilProactiveSuggestionsSettingsBridge';

interface AmbientState {
  enabled: boolean;
  frequencySeconds: number;
  evaluationModel: string;
  mode: string;
  enabledCapabilities: Set<string>;
  autoExecuteCapabilities: Set<string>;
  minimumConfidence: number;
  cooldownMinutes: number;
  excludedAppNames: string[];
}

function strings(value: unknown): string[] {
  return asArray(value).filter((entry): entry is string => typeof entry === 'string');
}

export function parseAmbientSettings(raw: unknown): AmbientState {
  const s = asRecord(raw);
  return {
    enabled: bool(s.enabled),
    frequencySeconds: num(s.frequency_seconds, 120),
    evaluationModel: str(s.evaluation_model),
    mode: str(s.mode, 'suggestion_only'),
    enabledCapabilities: new Set(strings(s.enabled_capabilities)),
    autoExecuteCapabilities: new Set(strings(s.auto_execute_capabilities)),
    minimumConfidence: num(s.minimum_confidence, 0.75),
    cooldownMinutes: num(s.cooldown_minutes, 30),
    excludedAppNames: strings(s.excluded_app_names),
  };
}

function sorted(values: Set<string>): string[] {
  return [...values].sort();
}

interface UpdatePlan {
  patch: JsonRecord;
  success: string;
  failure: string;
}

/** Ports `AmbientSuggestionSettingsViewModel` and `SettingsShellWindowController+ProactiveSuggestionsSettings`. */
export class ProactiveSuggestionsSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private state: AmbientState = parseAmbientSettings({ enabled_capabilities: ['assistant_session'] });
  private loaded: AmbientState | null = null;
  private models: ReasoningModelChoice[] = [];
  private loadGeneration = 0;
  private isLoading = false;

  constructor(private readonly deps: SettingsPanelDeps & { onSettingsChanged: () => void }) {}

  async handleReady(windowId: string): Promise<void> {
    const generation = ++this.loadGeneration;
    this.isLoading = true;
    let statusMessage: string | null = null;
    try {
      this.models = await fetchReasoningModelChoices(this.deps.api);
    } catch (error) {
      statusMessage = `Error loading Ambient evaluator models: ${errorMessage(error, 'the request failed')}`;
    }
    try {
      this.apply(parseAmbientSettings(asRecord(await this.deps.api.getJson<unknown>('/settings/ambient-suggestions')).settings));
      if (this.selectedModelUnavailable()) statusMessage = `Selected evaluator model is not currently available: ${this.state.evaluationModel}`;
    } catch (error) {
      statusMessage = `Error loading Proactive Suggestions settings: ${errorMessage(error, 'the request failed')}`;
    }
    if (!this.state.evaluationModel) {
      const first = this.models.find((model) => model.isLocal) ?? this.models[0];
      if (first) this.state.evaluationModel = first.id;
    }
    this.isLoading = false;
    if (generation !== this.loadGeneration) return;
    if (statusMessage?.includes('Error')) {
      this.deps.emit(windowId, BRIDGE, { type: 'loadError', message: statusMessage });
      return;
    }
    this.deps.emit(windowId, BRIDGE, { ...this.stateEvent('init'), protocolVersion: 1 });
  }

  /** Home's quick toggle: reloads the saved settings, then saves the change the way this tab does. */
  async setEnabled(enabled: boolean): Promise<boolean> {
    try {
      this.apply(parseAmbientSettings(asRecord(await this.deps.api.getJson<unknown>('/settings/ambient-suggestions')).settings));
      const response = asRecord(await this.deps.api.putJson<unknown>('/settings/ambient-suggestions', { enabled }));
      this.apply(parseAmbientSettings(response.updated_settings));
      this.deps.onSettingsChanged();
      return true;
    } catch {
      if (this.loaded) this.apply(this.loaded);
      return false;
    }
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    const type = str(body.type);
    const requestId = requestIdOf(body);
    if (!requestId) return logMalformed('PROACTIVE_SUGGESTIONS_SETTINGS', type);
    const plan = this.planFor(type, body);
    if (!plan) return logMalformed('PROACTIVE_SUGGESTIONS_SETTINGS', type);
    let failure: string | null = null;
    if (!this.isLoading) {
      try {
        const response = asRecord(await this.deps.api.putJson<unknown>('/settings/ambient-suggestions', plan.patch));
        this.apply(parseAmbientSettings(response.updated_settings));
        this.deps.onSettingsChanged();
      } catch (error) {
        if (this.loaded) this.apply(this.loaded);
        failure = `${plan.failure}: ${errorMessage(error, 'the request failed')}`;
      }
    }
    this.deps.emit(windowId, BRIDGE, this.stateEvent('snapshot'));
    this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status: failure ? 'error' : 'success', ...(failure ? { message: failure } : {}) });
  }

  private planFor(type: string, body: JsonRecord): UpdatePlan | null {
    const s = this.state;
    const n = (key: string) => (typeof body[key] === 'number' && Number.isFinite(body[key]) ? (body[key] as number) : null);
    const flag = typeof body.enabled === 'boolean' ? body.enabled : null;
    switch (type) {
      case 'requestUpdateEnabled':
        if (flag === null) return null;
        return { patch: { enabled: flag }, success: flag ? 'Proactive Suggestions enabled.' : 'Proactive Suggestions disabled.', failure: 'Error updating Proactive Suggestions enabled state' };
      case 'requestUpdateMode':
        if (typeof body.mode !== 'string') return null;
        return { patch: { mode: body.mode }, success: 'Proactive Suggestions mode updated.', failure: 'Error updating Proactive Suggestions mode' };
      case 'requestUpdateFrequencySeconds': {
        const seconds = n('frequencySeconds');
        if (seconds === null) return null;
        const clamped = Math.min(Math.max(seconds, 1), 3600);
        s.frequencySeconds = clamped;
        return { patch: { frequency_seconds: clamped }, success: 'Proactive Suggestions frequency updated.', failure: 'Error updating Proactive Suggestions frequency' };
      }
      case 'requestUpdateEvaluationModel':
        if (typeof body.evaluationModel !== 'string') return null;
        return { patch: { evaluation_model: body.evaluationModel }, success: 'Proactive Suggestions evaluator model updated.', failure: 'Error updating Proactive Suggestions evaluator model' };
      case 'requestUpdateMinimumConfidence': {
        const confidence = n('minimumConfidence');
        if (confidence === null) return null;
        const clamped = Math.min(Math.max(confidence, 0), 1);
        s.minimumConfidence = clamped;
        return { patch: { minimum_confidence: clamped }, success: 'Proactive Suggestions confidence threshold updated.', failure: 'Error updating Proactive Suggestions confidence threshold' };
      }
      case 'requestUpdateCooldownMinutes': {
        const minutes = n('cooldownMinutes');
        if (minutes === null) return null;
        return { patch: { cooldown_minutes: minutes }, success: 'Proactive Suggestions cooldown updated.', failure: 'Error updating Proactive Suggestions cooldown' };
      }
      case 'requestUpdateEnabledCapability': {
        if (typeof body.capability !== 'string' || flag === null) return null;
        if (flag) s.enabledCapabilities.add(body.capability);
        else {
          s.enabledCapabilities.delete(body.capability);
          s.autoExecuteCapabilities.delete(body.capability);
        }
        return { patch: { enabled_capabilities: sorted(s.enabledCapabilities) }, success: 'Proactive Suggestions enabled capabilities updated.', failure: 'Error updating Proactive Suggestions enabled capabilities' };
      }
      case 'requestUpdateAutoExecuteCapability': {
        if (typeof body.capability !== 'string' || flag === null) return null;
        if (flag) {
          s.enabledCapabilities.add(body.capability);
          s.autoExecuteCapabilities.add(body.capability);
        } else {
          s.autoExecuteCapabilities.delete(body.capability);
        }
        return { patch: { enabled_capabilities: sorted(s.enabledCapabilities), auto_execute_capabilities: sorted(s.autoExecuteCapabilities) }, success: 'Proactive Suggestions auto-execute capabilities updated.', failure: 'Error updating Proactive Suggestions auto-execute capabilities' };
      }
      case 'requestUpdateExcludedAppNames': {
        if (!Array.isArray(body.excludedAppNames) || !body.excludedAppNames.every((name) => typeof name === 'string')) return null;
        const names = (body.excludedAppNames as string[]).flatMap((name) => name.split('\n')).map((name) => name.trim()).filter(Boolean);
        return { patch: { excluded_app_names: names }, success: 'Proactive Suggestions exclusions updated.', failure: 'Error updating Proactive Suggestions exclusions' };
      }
      default:
        return null;
    }
  }

  private apply(state: AmbientState): void {
    this.loaded = { ...state, enabledCapabilities: new Set(state.enabledCapabilities), autoExecuteCapabilities: new Set(state.autoExecuteCapabilities), excludedAppNames: [...state.excludedAppNames] };
    this.state = { ...state, enabledCapabilities: new Set(state.enabledCapabilities), autoExecuteCapabilities: new Set(state.autoExecuteCapabilities), excludedAppNames: [...state.excludedAppNames] };
  }

  private selectedModelUnavailable(): boolean {
    return this.state.evaluationModel !== '' && !this.models.some((model) => model.id === this.state.evaluationModel);
  }

  private stateEvent(type: 'init' | 'snapshot'): JsonRecord {
    const s = this.state;
    return {
      type,
      isLoading: this.isLoading,
      ...(this.isLoading
        ? {}
        : {
            settings: {
              enabled: s.enabled,
              mode: s.mode,
              frequencySeconds: s.frequencySeconds,
              evaluationModel: s.evaluationModel,
              selectedEvaluationModelIsUnavailable: this.selectedModelUnavailable(),
              minimumConfidence: s.minimumConfidence,
              cooldownMinutes: s.cooldownMinutes,
              enabledCapabilities: sorted(s.enabledCapabilities),
              autoExecuteCapabilities: sorted(s.autoExecuteCapabilities),
              excludedAppNames: [...s.excludedAppNames],
              localModels: this.models.filter((model) => model.isLocal),
              apiModels: this.models.filter((model) => !model.isLocal),
            },
          }),
    };
  }
}
