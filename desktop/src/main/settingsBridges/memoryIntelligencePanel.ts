import type { ProfileEditorRequest } from '../panels/profileEditorHost';
import { getMemoryIntelligenceSettings, loadMemoryReasoningModelOptions, memoryRunSummary, putMemoryIntelligenceSettings, runMemoryIntelligenceNow, type MemoryIntelligenceSettings } from './memoryIntelligenceModel';
import type { ReasoningDefaultsModelInfo } from './reasoningDefaultsModel';
import { asArray, asRecord, logMalformed, optionalStr, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilMemoryIntelligenceSettingsBridge';
const unreadable = () => new Error('Basil returned memory data that could not be read.');

/** `ReactMemorySettingPatch`: the field, its backend key, and a value of the type that field takes. */
export function parseMemorySettingPatch(body: JsonRecord): { key: string; value: boolean | string | null } | null {
  switch (body.field) {
    case 'memoryAfterTaskEnabled':
      return typeof body.value === 'boolean' ? { key: 'memory_after_task_enabled', value: body.value } : null;
    case 'memoryDailyEnabled':
      return typeof body.value === 'boolean' ? { key: 'memory_daily_enabled', value: body.value } : null;
    case 'memoryDailyTimeLocal':
      return typeof body.value === 'string' ? { key: 'memory_daily_time_local', value: body.value } : null;
    case 'memoryProcessingModel':
      if (!('value' in body)) return null;
      if (body.value === null) return { key: 'memory_processing_model', value: null };
      return typeof body.value === 'string' && body.value.trim() ? { key: 'memory_processing_model', value: body.value } : null;
    default:
      return null;
  }
}

/** `MemoryDocumentDTO` in the page's shape. */
export function parseMemoryDocument(raw: unknown): JsonRecord {
  const d = asRecord(raw);
  const cap = d.cap_bytes ?? null;
  const updated = d.updated_at ?? null;
  if (typeof d.file_name !== 'string' || typeof d.content !== 'string' || !Number.isInteger(d.size_bytes) || (cap !== null && !Number.isInteger(cap)) || (updated !== null && typeof updated !== 'string')) throw unreadable();
  return { fileName: d.file_name, sizeBytes: d.size_bytes, capBytes: cap, updatedAt: updated };
}

/** `MemoryProposalDTO` in the page's shape. */
export function parseMemoryProposal(raw: unknown): JsonRecord {
  const p = asRecord(raw);
  if (typeof p.id !== 'string' || typeof p.target_file_name !== 'string' || typeof p.entry !== 'string' || typeof p.source !== 'string' || typeof p.created_at !== 'string' || typeof p.status !== 'string') throw unreadable();
  if ((p.why ?? null) !== null && typeof p.why !== 'string') throw unreadable();
  if ((p.confidence ?? null) !== null && typeof p.confidence !== 'string') throw unreadable();
  return { id: p.id, targetFileName: p.target_file_name, entry: p.entry, why: optionalStr(p.why), confidence: optionalStr(p.confidence), createdAt: p.created_at };
}

export interface MemoryIntelligencePanelDeps extends SettingsPanelDeps {
  openProfileEditor: (request: ProfileEditorRequest, onClose: (didChange: boolean) => void) => void;
}

/** Port of `SettingsShellWindowController+MemoryIntelligenceSettings`. */
export class MemoryIntelligenceSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private windowId: string | null = null;
  private settings: MemoryIntelligenceSettings | null = null;
  private documents: JsonRecord[] = [];
  private proposals: JsonRecord[] = [];
  private models: ReasoningDefaultsModelInfo[] = [];

  constructor(private readonly deps: MemoryIntelligencePanelDeps) {}

  private event(type: 'init' | 'snapshot', settings: MemoryIntelligenceSettings): JsonRecord {
    return {
      type,
      ...(type === 'init' ? { protocolVersion: 1 } : {}),
      settings: {
        memoryAfterTaskEnabled: settings.memoryAfterTaskEnabled,
        memoryDailyEnabled: settings.memoryDailyEnabled,
        memoryDailyTimeLocal: settings.memoryDailyTimeLocal,
        memoryProcessingModel: settings.memoryProcessingModel,
      },
      proposals: this.proposals,
      documents: this.documents,
      availableModels: this.models.map((model) => ({ id: model.id, displayName: model.displayName })),
    };
  }

  private send(event: JsonRecord): void {
    if (this.windowId) this.deps.emit(this.windowId, BRIDGE, event);
  }

  private result(requestId: string, succeeded: boolean, message?: string): void {
    this.send({ type: 'intentResult', requestId, status: succeeded ? 'success' : 'error', ...(message ? { message } : {}) });
  }

  private async loadLists(): Promise<{ documents: JsonRecord[]; proposals: JsonRecord[] }> {
    const documents = asRecord(await this.deps.api.getJson<unknown>('/memory/')).documents;
    const proposals = asRecord(await this.deps.api.getJson<unknown>('/memory/promotions')).proposals;
    if (!Array.isArray(documents) || !Array.isArray(proposals)) throw unreadable();
    return { documents: asArray(documents).map(parseMemoryDocument), proposals: asArray(proposals).map(parseMemoryProposal) };
  }

  private async reloadListsAndSendSnapshot(settings: MemoryIntelligenceSettings): Promise<void> {
    const { documents, proposals } = await this.loadLists();
    this.documents = documents;
    this.proposals = proposals;
    this.send(this.event('snapshot', settings));
  }

  async handleReady(windowId: string): Promise<void> {
    this.windowId = windowId;
    try {
      const settings = await getMemoryIntelligenceSettings(this.deps.api);
      const { documents, proposals } = await this.loadLists();
      if (this.models.length === 0) this.models = await loadMemoryReasoningModelOptions(this.deps.api);
      this.settings = settings;
      this.documents = documents;
      this.proposals = proposals;
      this.send(this.event('init', settings));
    } catch {
      this.send({ type: 'loadError', message: 'Failed to load Personal Context settings.' });
    }
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    this.windowId = windowId;
    const type = str(body.type);
    if (type === 'openMemoryFile') {
      if (typeof body.fileName !== 'string') return logMalformed('MEMORY_INTELLIGENCE', type);
      if (this.documents.some((d) => d.fileName === body.fileName)) this.openEditor({ kind: 'memoryFile', name: body.fileName });
      return;
    }
    if (type === 'openMemoryProposal') {
      if (typeof body.id !== 'string') return logMalformed('MEMORY_INTELLIGENCE', type);
      if (this.proposals.some((p) => p.id === body.id)) this.openEditor({ kind: 'memoryProposal', id: body.id });
      return;
    }
    const requestId = requestIdOf(body);
    if (!requestId) return logMalformed('MEMORY_INTELLIGENCE', type || 'unknown');
    switch (type) {
      case 'updateSetting': {
        const patch = parseMemorySettingPatch(body);
        if (!patch) return logMalformed('MEMORY_INTELLIGENCE', type);
        return this.putSetting(requestId, patch);
      }
      case 'runIntelligenceNow':
        return this.runNow(requestId);
      case 'declineProposal':
        if (typeof body.id !== 'string') return logMalformed('MEMORY_INTELLIGENCE', type);
        if (!this.proposals.some((p) => p.id === body.id)) return this.result(requestId, false, 'The selected memory proposal is unavailable.');
        return this.decline(requestId, body.id);
      default:
        logMalformed('MEMORY_INTELLIGENCE', type);
    }
  }

  private async putSetting(requestId: string, patch: { key: string; value: boolean | string | null }): Promise<void> {
    if (!this.settings) return this.result(requestId, false, 'Memory settings have not finished loading.');
    if (patch.key === 'memory_processing_model' && typeof patch.value === 'string' && !this.models.some((model) => model.id === patch.value)) {
      return this.result(requestId, false, 'The selected evaluator model is unavailable.');
    }
    try {
      this.settings = await putMemoryIntelligenceSettings(this.deps.api, { [patch.key]: patch.value });
    } catch {
      return this.result(requestId, false, 'Failed to update memory setting.');
    }
    this.result(requestId, true);
    this.send(this.event('snapshot', this.settings));
  }

  private async runNow(requestId: string): Promise<void> {
    const settings = this.settings;
    if (!settings) return this.result(requestId, false, 'Memory settings have not finished loading.');
    let summary: { ok: boolean; message: string };
    try {
      const result = await runMemoryIntelligenceNow(this.deps.api);
      summary = result.errors.length === 0 ? { ok: true, message: memoryRunSummary(result) } : { ok: false, message: `Memory intelligence completed with errors: ${result.errors.join(', ')}` };
    } catch {
      return this.result(requestId, false, 'Failed to run memory intelligence.');
    }
    try {
      await this.reloadListsAndSendSnapshot(settings);
    } catch {
      return this.result(requestId, false, 'Memory intelligence ran, but the refreshed lists are unavailable. Reopen this tab to retry.');
    }
    this.result(requestId, summary.ok, summary.message);
  }

  private async decline(requestId: string, id: string): Promise<void> {
    const settings = this.settings;
    if (!settings) return this.result(requestId, false, 'Memory settings have not finished loading.');
    try {
      await this.deps.api.postJson(`/memory/promotions/${encodeURIComponent(id)}/decline`);
    } catch {
      return this.result(requestId, false, 'Failed to decline proposal.');
    }
    try {
      await this.reloadListsAndSendSnapshot(settings);
      this.result(requestId, true);
    } catch {
      this.result(requestId, false, 'Proposal was declined, but the refreshed list is unavailable. Reopen this tab to retry.');
    }
  }

  private openEditor(request: ProfileEditorRequest): void {
    this.deps.openProfileEditor(request, (didChange) => {
      const settings = this.settings;
      if (!didChange || !settings) return;
      void this.reloadListsAndSendSnapshot(settings).catch(() => {});
    });
  }
}
