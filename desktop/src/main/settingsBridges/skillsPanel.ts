import type { ProfileEditorRequest } from '../panels/profileEditorHost';
import { getMemoryIntelligenceSettings, memoryIntelligenceSettingsBody, memoryRunSummary, putMemoryIntelligenceSettings, runMemoryIntelligenceNow, sortedByDisplayName, type MemoryIntelligenceSettings } from './memoryIntelligenceModel';
import type { ReasoningDefaultsModel, ReasoningDefaultsModelInfo } from './reasoningDefaultsModel';
import { asArray, asRecord, errorMessage, logMalformed, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilSkillsSettingsBridge';

interface SkillCandidate {
  id: string;
  title: string;
  whenToUse: string;
  createdAt: string;
  observationCount: number;
}

interface SavedSkill {
  slug: string;
  title: string;
  whenToUse: string;
  version: number;
  observationCount: number;
  lastUsed: string | null;
  sizeBytes: number;
  capBytes: number;
}

const stringList = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === 'string');
const unreadable = () => new Error('Basil returned skills that could not be read.');

/** `SkillCandidateDTO`: every field is required. */
export function parseSkillCandidate(raw: unknown): SkillCandidate {
  const c = asRecord(raw);
  if (typeof c.id !== 'string' || typeof c.title !== 'string' || typeof c.when_to_use !== 'string' || !stringList(c.triggers) || typeof c.procedure_markdown !== 'string' || typeof c.expected_result !== 'string' || !stringList(c.source_task_ids) || typeof c.source !== 'string' || typeof c.created_at !== 'string' || typeof c.status !== 'string' || !Number.isInteger(c.observation_count)) throw unreadable();
  return { id: c.id, title: c.title, whenToUse: c.when_to_use, createdAt: c.created_at, observationCount: c.observation_count as number };
}

/** `SkillDTO`: only `last_used` may be missing. */
export function parseSavedSkill(raw: unknown): SavedSkill {
  const s = asRecord(raw);
  const lastUsed = s.last_used ?? null;
  if (typeof s.slug !== 'string' || typeof s.title !== 'string' || typeof s.when_to_use !== 'string' || !stringList(s.triggers) || !Number.isInteger(s.size_bytes) || !Number.isInteger(s.cap_bytes) || (lastUsed !== null && typeof lastUsed !== 'string') || !Number.isInteger(s.observation_count) || !Number.isInteger(s.version)) throw unreadable();
  return { slug: s.slug, title: s.title, whenToUse: s.when_to_use, version: s.version as number, observationCount: s.observation_count as number, lastUsed: lastUsed as string | null, sizeBytes: s.size_bytes as number, capBytes: s.cap_bytes as number };
}

export interface SkillsPanelDeps extends SettingsPanelDeps {
  reasoning: ReasoningDefaultsModel;
  confirmDestructive: (title: string, message: string, confirmLabel: string) => Promise<boolean>;
  openProfileEditor: (request: ProfileEditorRequest, onClose: (didChange: boolean) => void) => void;
  reconciliation: { open(onClose: () => void): void; focusOrReopen(): void };
}

/** Port of `SettingsShellWindowController+SkillsSettings` and the skills half of `ReasoningSettingsViewModel`. */
export class SkillsSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private windowId: string | null = null;
  private candidates: SkillCandidate[] = [];
  private skills: SavedSkill[] = [];
  private settings: MemoryIntelligenceSettings | null = null;
  private reconciliationActive = false;
  private isLoading = false;
  private isRunning = false;
  private statusMessage: string | null = null;
  private statusIsError = false;
  private readonly pendingCandidates = new Set<string>();
  private readonly pendingDeletions = new Set<string>();
  private loadGeneration = 0;
  private stateGeneration = 0;
  private openingWorkspace = false;

  constructor(private readonly deps: SkillsPanelDeps) {}

  private availableModels(): ReasoningDefaultsModelInfo[] {
    const { localModels, apiModels, customModels, useApiModels } = this.deps.reasoning.state;
    return sortedByDisplayName(useApiModels ? [...localModels, ...apiModels, ...customModels] : localModels);
  }

  private payload(type: 'init' | 'snapshot'): JsonRecord {
    const s = this.settings;
    return {
      type,
      ...(type === 'init' ? { protocolVersion: 1 } : {}),
      skillCandidates: this.candidates,
      savedSkills: this.skills,
      reconciliationActive: this.reconciliationActive,
      skillAfterTaskEnabled: s?.skillAfterTaskEnabled ?? false,
      skillDailyEnabled: s?.skillDailyEnabled ?? false,
      skillDailyTimeLocal: s?.skillDailyTimeLocal ?? '03:00',
      skillProcessingModel: s?.skillProcessingModel ?? null,
      skillReconciliationMinInstances: s?.skillReconciliationMinInstances ?? 2,
      availableSkillProcessingModels: this.availableModels().map((model) => ({ id: model.id, displayName: model.displayName })),
      pendingCandidateActionIDs: [...this.pendingCandidates],
      pendingSkillDeletionSlugs: [...this.pendingDeletions],
      isLoadingSkillsState: this.isLoading,
      isRunningSkillsIntelligence: this.isRunning,
      statusMessage: this.statusMessage,
    };
  }

  private send(event: JsonRecord): void {
    if (this.windowId) this.deps.emit(this.windowId, BRIDGE, event);
  }

  private setError(message: string): void {
    this.statusMessage = message;
    this.statusIsError = true;
  }

  async loadSkillsState(): Promise<void> {
    this.stateGeneration += 1;
    const generation = this.stateGeneration;
    this.isLoading = true;
    this.statusMessage = null;
    this.statusIsError = false;
    try {
      const [settings, candidates, skills, status] = await Promise.all([
        getMemoryIntelligenceSettings(this.deps.api),
        this.deps.api.getJson<unknown>('/memory/skill-candidates'),
        this.deps.api.getJson<unknown>('/memory/skills'),
        this.deps.api.getJson<unknown>('/memory/reconciliation/session/status'),
      ]);
      if (generation !== this.stateGeneration) return;
      const candidateRows = asRecord(candidates).candidates;
      const skillRows = asRecord(skills).skills;
      const active = asRecord(status).active;
      if (!Array.isArray(candidateRows) || !Array.isArray(skillRows) || typeof active !== 'boolean') throw unreadable();
      this.settings = settings;
      this.candidates = asArray(candidateRows).map(parseSkillCandidate);
      this.skills = asArray(skillRows).map(parseSavedSkill);
      this.reconciliationActive = active;
    } catch (error) {
      if (generation !== this.stateGeneration) return;
      this.setError(`Error loading skills: ${errorMessage(error, 'The request failed.')}`);
    }
    if (generation === this.stateGeneration) this.isLoading = false;
  }

  async handleReady(windowId: string): Promise<void> {
    this.windowId = windowId;
    this.loadGeneration += 1;
    const generation = this.loadGeneration;
    await Promise.all([this.deps.reasoning.loadReasoningModels(), this.loadSkillsState()]);
    if (generation !== this.loadGeneration) return;
    this.send(this.payload('init'));
  }

  private reject(requestId: string, message: string): void {
    this.send(this.payload('snapshot'));
    this.send({ type: 'intentResult', requestId, status: 'error', message });
  }

  /** `performSkillsAction`: clears the status, runs the action, then reports the status it left as the result. */
  private async perform(requestId: string, action: () => Promise<void>): Promise<void> {
    this.loadGeneration += 1;
    this.statusMessage = null;
    this.statusIsError = false;
    await action();
    this.send(this.payload('snapshot'));
    const message = this.statusMessage;
    this.send({ type: 'intentResult', requestId, status: this.statusIsError ? 'error' : 'success', ...(message ? { message } : {}) });
  }

  private async updateSettings(mutate: (settings: MemoryIntelligenceSettings) => MemoryIntelligenceSettings): Promise<void> {
    try {
      const current = await getMemoryIntelligenceSettings(this.deps.api);
      this.settings = await putMemoryIntelligenceSettings(this.deps.api, memoryIntelligenceSettingsBody(mutate(current)));
    } catch (error) {
      this.setError(`Error updating skill settings: ${errorMessage(error, 'The request failed.')}`);
    }
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    this.windowId = windowId;
    const type = str(body.type);
    switch (type) {
      case 'openSkillCandidate':
        if (typeof body.id !== 'string') return logMalformed('SKILLS_SETTINGS', type);
        if (!this.reconciliationActive && this.candidates.some((c) => c.id === body.id)) this.openEditor({ kind: 'skillCandidate', id: body.id });
        return;
      case 'openSkill':
        if (typeof body.slug !== 'string') return logMalformed('SKILLS_SETTINGS', type);
        if (!this.reconciliationActive && this.skills.some((s) => s.slug === body.slug)) this.openEditor({ kind: 'skill', slug: body.slug });
        return;
      case 'openReconciliationWorkspace':
        await this.openReconciliationWorkspace();
        return;
      case 'focusReconciliationWorkspace':
        this.deps.reconciliation.focusOrReopen();
        return;
      default:
        break;
    }
    const requestId = requestIdOf(body);
    if (!requestId) return logMalformed('SKILLS_SETTINGS', type || 'unknown');
    switch (type) {
      case 'requestUpdateSkillAfterTaskEnabled':
        if (typeof body.enabled !== 'boolean') return logMalformed('SKILLS_SETTINGS', type);
        return this.perform(requestId, () => this.updateSettings((s) => ({ ...s, skillAfterTaskEnabled: body.enabled as boolean })));
      case 'requestUpdateSkillDailyEnabled':
        if (typeof body.enabled !== 'boolean') return logMalformed('SKILLS_SETTINGS', type);
        return this.perform(requestId, () => this.updateSettings((s) => ({ ...s, skillDailyEnabled: body.enabled as boolean })));
      case 'requestUpdateSkillDailyTimeLocal':
        if (typeof body.time !== 'string') return logMalformed('SKILLS_SETTINGS', type);
        return this.perform(requestId, () => this.updateSettings((s) => ({ ...s, skillDailyTimeLocal: body.time as string })));
      case 'requestUpdateSkillProcessingModel': {
        const modelId = typeof body.modelId === 'string' ? body.modelId : null;
        if (modelId !== null && !this.availableModels().some((model) => model.id === modelId)) return this.reject(requestId, 'The selected evaluator model is unavailable.');
        return this.perform(requestId, () => this.updateSettings((s) => ({ ...s, skillProcessingModel: modelId })));
      }
      case 'requestUpdateSkillReconciliationMinInstances': {
        const value = body.minInstances;
        if (typeof value !== 'number' || !Number.isFinite(value)) return logMalformed('SKILLS_SETTINGS', type);
        const minInstances = Math.trunc(value);
        if (this.reconciliationActive) return this.reject(requestId, 'Reconciliation settings are unavailable while the reconciliation workspace is open.');
        if (minInstances < 1 || minInstances > 20) return this.reject(requestId, 'The reconciliation threshold must be between 1 and 20 observations.');
        return this.perform(requestId, () => this.updateSettings((s) => ({ ...s, skillReconciliationMinInstances: Math.max(1, minInstances) })));
      }
      case 'requestDeclineCandidate': {
        if (typeof body.id !== 'string') return logMalformed('SKILLS_SETTINGS', type);
        const id = body.id;
        if (this.reconciliationActive) return this.reject(requestId, 'Skill candidates are locked while the reconciliation workspace is open.');
        if (!this.candidates.some((c) => c.id === id)) return this.reject(requestId, 'That skill candidate is no longer available.');
        return this.perform(requestId, () => this.declineCandidate(id));
      }
      case 'requestDeleteSkill':
        if (typeof body.slug !== 'string') return logMalformed('SKILLS_SETTINGS', type);
        return this.confirmAndDelete(requestId, body.slug);
      case 'requestRunIntelligenceNow':
        if (this.reconciliationActive || this.isRunning) return this.reject(requestId, 'Skill intelligence is already running or locked by the reconciliation workspace.');
        return this.perform(requestId, () => this.runIntelligenceNow());
      default:
        logMalformed('SKILLS_SETTINGS', type);
    }
  }

  private async declineCandidate(id: string): Promise<void> {
    if (this.pendingCandidates.has(id)) return;
    this.pendingCandidates.add(id);
    try {
      await this.deps.api.postJson(`/memory/skill-candidates/${encodeURIComponent(id)}/decline`);
      this.pendingCandidates.delete(id);
      await this.loadSkillsState();
    } catch (error) {
      this.setError(`Error declining candidate: ${errorMessage(error, 'The request failed.')}`);
    }
    this.pendingCandidates.delete(id);
  }

  private async confirmAndDelete(requestId: string, slug: string): Promise<void> {
    if (this.reconciliationActive) return this.reject(requestId, 'Saved skills are locked while the reconciliation workspace is open.');
    const skill = this.skills.find((s) => s.slug === slug);
    if (!skill) return this.reject(requestId, 'That saved skill is no longer available.');
    const confirmed = await this.deps.confirmDestructive(`Delete "${skill.title}"?`, 'This removes the saved skill. This cannot be undone.', 'Delete Skill');
    if (!confirmed) {
      this.send({ type: 'intentResult', requestId, status: 'success' });
      return;
    }
    await this.perform(requestId, () => this.deleteSkill(slug));
  }

  private async deleteSkill(slug: string): Promise<void> {
    if (this.pendingDeletions.has(slug)) return;
    this.pendingDeletions.add(slug);
    try {
      await this.deps.api.deleteJson(`/memory/skills/${encodeURIComponent(slug)}`);
      this.pendingDeletions.delete(slug);
      await this.loadSkillsState();
    } catch (error) {
      this.setError(`Error deleting skill: ${errorMessage(error, 'The request failed.')}`);
    }
    this.pendingDeletions.delete(slug);
  }

  private async runIntelligenceNow(): Promise<void> {
    this.isRunning = true;
    this.send(this.payload('snapshot'));
    try {
      const result = await runMemoryIntelligenceNow(this.deps.api);
      await this.loadSkillsState();
      if (result.errors.length === 0) {
        this.statusMessage = memoryRunSummary(result);
      } else {
        this.setError(`Completed with errors: ${result.errors.join(', ')}`);
      }
    } catch (error) {
      this.setError(`Error running skill intelligence: ${errorMessage(error, 'The request failed.')}`);
    }
    this.isRunning = false;
  }

  private openEditor(request: ProfileEditorRequest): void {
    this.deps.openProfileEditor(request, (didChange) => {
      if (!didChange) return;
      void this.loadSkillsState().then(() => this.send(this.payload('snapshot')));
    });
  }

  /** `openReconciliationWorkspace`: an active session just brings its window forward; otherwise one starts and freezes background skill capture until the window closes. */
  private async openReconciliationWorkspace(): Promise<void> {
    if (this.openingWorkspace) return;
    this.openingWorkspace = true;
    try {
      let active = false;
      try {
        active = asRecord(await this.deps.api.getJson<unknown>('/memory/reconciliation/session/status')).active === true;
      } catch {
        active = false;
      }
      if (active) {
        this.reconciliationActive = true;
        this.deps.reconciliation.focusOrReopen();
        return;
      }
      try {
        await this.deps.api.postJson('/memory/reconciliation/session');
        this.reconciliationActive = true;
        this.deps.reconciliation.open(() => {
          this.reconciliationActive = false;
          void this.loadSkillsState().then(() => this.send(this.payload('snapshot')));
        });
      } catch (error) {
        this.setError(`Error starting reconciliation: ${errorMessage(error, 'The request failed.')}`);
      }
    } finally {
      this.openingWorkspace = false;
      this.send(this.payload('snapshot'));
    }
  }
}
