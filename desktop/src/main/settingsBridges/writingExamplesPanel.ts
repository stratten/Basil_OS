import { asArray, asRecord, logMalformed, num, optionalStr, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilWritingExamplesSettingsBridge';

export const WRITING_FILTERS = ['all', 'email_reply', 'email_compose', 'social_media', 'document'] as const;
export type WritingFilter = (typeof WRITING_FILTERS)[number];

const FILTER_LABELS: Record<WritingFilter, string> = {
  all: 'All',
  email_reply: 'Email Reply',
  email_compose: 'Email Compose',
  social_media: 'Social Media',
  document: 'Document',
};

function isFilter(value: unknown): value is WritingFilter {
  return typeof value === 'string' && (WRITING_FILTERS as readonly string[]).includes(value);
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? (value as string[]) : null;
}

/** A sample as the Settings page shows it; a row missing a required `WritingSample` field fails the list. */
export function samplePayload(raw: unknown): JsonRecord | null {
  const s = asRecord(raw);
  if (typeof s.id !== 'string' || typeof s.context_type !== 'string' || typeof s.content !== 'string' || typeof s.created_at !== 'string') return null;
  const created = new Date(s.created_at);
  if (Number.isNaN(created.getTime())) return null;
  return { id: s.id, contextType: s.context_type, content: s.content, recipient: optionalStr(s.recipient), createdAt: created.toISOString().replace(/\.\d{3}Z$/, 'Z') };
}

/** `CommunicationStyleProfile` in the page's shape, or null when a required field is missing. */
export function styleProfilePayload(raw: unknown): JsonRecord | null {
  const p = asRecord(raw);
  const a = asRecord(p.style_attributes);
  const greetings = strings(a.greeting_patterns);
  const closings = strings(a.closing_patterns);
  const tone = strings(a.tone_markers);
  if (typeof p.context_type !== 'string' || typeof p.confidence !== 'number' || typeof p.sample_count !== 'number') return null;
  if (typeof a.formality_level !== 'number' || typeof a.avg_sentence_length !== 'number' || !greetings || !closings || !tone || typeof a.paragraph_structure !== 'string') return null;
  return {
    contextType: p.context_type,
    confidence: p.confidence,
    sampleCount: Math.trunc(num(p.sample_count)),
    styleAttributes: {
      formalityLevel: a.formality_level,
      avgSentenceLength: a.avg_sentence_length,
      greetingPatterns: greetings,
      closingPatterns: closings,
      toneMarkers: tone,
      paragraphStructure: a.paragraph_structure,
      styleSummary: optionalStr(a.style_summary),
    },
  };
}

export function deleteAllConfirmation(filter: WritingFilter): { title: string; message: string; confirmLabel: string } {
  return {
    title: 'Delete All Writing Samples',
    message: filter === 'all' ? 'Are you sure you want to delete all writing samples? This action cannot be undone.' : `Are you sure you want to delete all ${FILTER_LABELS[filter]} samples? This action cannot be undone.`,
    confirmLabel: 'Delete All',
  };
}

export interface WritingExamplesPanelDeps extends SettingsPanelDeps {
  confirmDestructive: (title: string, message: string, confirmLabel: string) => Promise<boolean>;
  writeClipboardText: (text: string) => void;
}

/** Port of `SettingsShellWindowController+WritingExamplesSettings`. */
export class WritingExamplesSettingsPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private filter: WritingFilter = 'all';
  private generation = 0;
  private samples: JsonRecord[] = [];
  private style: JsonRecord | null = null;

  constructor(private readonly deps: WritingExamplesPanelDeps) {}

  private event(windowId: string, type: 'init' | 'snapshot', filter: WritingFilter, samples: JsonRecord[], style: JsonRecord | null, isLoadingSamples: boolean): void {
    this.deps.emit(windowId, BRIDGE, { type, ...(type === 'init' ? { protocolVersion: 1 } : {}), activeFilter: filter, isLoadingSamples, samples, styleProfile: style });
  }

  private result(windowId: string, requestId: string, status: 'success' | 'error' | 'canceled', message?: string): void {
    this.deps.emit(windowId, BRIDGE, { type: 'intentResult', requestId, status, ...(message ? { message } : {}) });
  }

  /** `fetchWritingExamplesSamplesAndStyle`: the style is only read for one context, and a failed style read is no style. */
  private async fetch(filter: WritingFilter): Promise<{ samples: JsonRecord[]; style: JsonRecord | null }> {
    const params = new URLSearchParams({ limit: '100', offset: '0' });
    if (filter !== 'all') params.set('context_type', filter);
    const response = asRecord(await this.deps.api.getJson<unknown>(`/user/writing-samples?${params.toString()}`));
    const samples = asArray(response.samples).map(samplePayload);
    if (!Array.isArray(response.samples) || samples.some((sample) => sample === null)) throw new Error('Basil returned writing samples that could not be read.');
    if (filter === 'all') return { samples: samples as JsonRecord[], style: null };
    let style: JsonRecord | null = null;
    try {
      style = styleProfilePayload(await this.deps.api.getJson<unknown>(`/user/style/${filter}`));
    } catch {
      style = null;
    }
    return { samples: samples as JsonRecord[], style };
  }

  async handleReady(windowId: string): Promise<void> {
    this.filter = 'all';
    this.generation += 1;
    const generation = this.generation;
    try {
      const { samples, style } = await this.fetch('all');
      if (generation !== this.generation) return;
      this.samples = samples;
      this.style = style;
      this.event(windowId, 'init', 'all', samples, style, false);
    } catch {
      if (generation !== this.generation) return;
      this.deps.emit(windowId, BRIDGE, { type: 'loadError', message: 'Failed to load Writing Examples settings.' });
    }
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    const type = str(body.type);
    if (type === 'setContextFilter') {
      if (!isFilter(body.filter)) return logMalformed('WRITING_EXAMPLES', type);
      await this.changeFilter(windowId, body.filter);
      return;
    }
    if (type === 'copySampleToClipboard') {
      if (typeof body.content !== 'string') return logMalformed('WRITING_EXAMPLES', type);
      this.deps.writeClipboardText(body.content);
      return;
    }
    const requestId = requestIdOf(body);
    if (!requestId) return logMalformed('WRITING_EXAMPLES', type || 'unknown');
    switch (type) {
      case 'requestDeleteSample':
        if (typeof body.id !== 'string') return logMalformed('WRITING_EXAMPLES', type);
        return this.deleteSample(windowId, requestId, body.id);
      case 'requestUpdateSample':
        if (typeof body.id !== 'string' || typeof body.content !== 'string' || typeof body.contextType !== 'string' || typeof body.recipient !== 'string') return logMalformed('WRITING_EXAMPLES', type);
        return this.updateSample(windowId, requestId, body.id, body.content, body.contextType, body.recipient);
      case 'requestAddSample':
        if (typeof body.content !== 'string' || typeof body.contextType !== 'string') return logMalformed('WRITING_EXAMPLES', type);
        return this.addSample(windowId, requestId, body.content, body.contextType, typeof body.recipient === 'string' ? body.recipient : null);
      case 'requestDeleteAllSamples':
        if (!isFilter(body.filter)) return logMalformed('WRITING_EXAMPLES', type);
        return this.deleteAll(windowId, requestId, body.filter);
      case 'analyzeStyle':
        if (!isFilter(body.filter)) return logMalformed('WRITING_EXAMPLES', type);
        return this.analyze(windowId, requestId, body.filter);
      default:
        logMalformed('WRITING_EXAMPLES', type);
    }
  }

  private async changeFilter(windowId: string, filter: WritingFilter): Promise<void> {
    this.filter = filter;
    this.generation += 1;
    const generation = this.generation;
    this.event(windowId, 'snapshot', filter, this.samples, null, true);
    try {
      const { samples, style } = await this.fetch(filter);
      if (generation !== this.generation) return;
      this.samples = samples;
      this.style = style;
      this.event(windowId, 'snapshot', filter, samples, style, false);
    } catch {
      if (generation !== this.generation) return;
      this.deps.emit(windowId, BRIDGE, { type: 'loadError', message: 'Failed to load writing samples for the selected filter.' });
    }
  }

  private async refreshAfterMutation(windowId: string, requestId: string): Promise<void> {
    const filter = this.filter;
    const generation = this.generation;
    try {
      const { samples, style } = await this.fetch(filter);
      if (generation === this.generation) {
        this.samples = samples;
        this.style = style;
        this.event(windowId, 'snapshot', filter, samples, style, false);
      }
      this.result(windowId, requestId, 'success');
    } catch {
      this.result(windowId, requestId, 'success', 'Sample saved, but the list could not be refreshed.');
    }
  }

  private async updateSample(windowId: string, requestId: string, id: string, content: string, contextType: string, recipient: string): Promise<void> {
    if (!contextType || contextType === 'all') return this.result(windowId, requestId, 'error', 'Choose a writing context.');
    const trimmed = recipient.trim();
    try {
      await this.deps.api.requestJson('PATCH', `/user/writing-samples/${encodeURIComponent(id)}`, { content, context_type: contextType, recipient: trimmed ? trimmed : null });
    } catch {
      return this.result(windowId, requestId, 'error', 'Failed to update sample.');
    }
    await this.refreshAfterMutation(windowId, requestId);
  }

  private async addSample(windowId: string, requestId: string, content: string, contextType: string, recipient: string | null): Promise<void> {
    if (!isFilter(contextType) || contextType === 'all') return this.result(windowId, requestId, 'error', 'Choose a writing context.');
    try {
      await this.deps.api.postJson('/user/writing-samples', { content, context_type: contextType, source_type: 'manual_entry', ...(recipient !== null ? { recipient } : {}) });
    } catch {
      return this.result(windowId, requestId, 'error', 'Failed to add sample.');
    }
    await this.refreshAfterMutation(windowId, requestId);
  }

  private async deleteSample(windowId: string, requestId: string, id: string): Promise<void> {
    const confirmed = await this.deps.confirmDestructive('Delete Writing Sample', 'Are you sure you want to delete this writing sample? This action cannot be undone.', 'Delete');
    if (!confirmed) return this.result(windowId, requestId, 'canceled');
    try {
      await this.deps.api.deleteJson(`/user/writing-samples/${encodeURIComponent(id)}`);
    } catch {
      return this.result(windowId, requestId, 'error', 'Failed to delete sample.');
    }
    this.samples = this.samples.filter((sample) => sample.id !== id);
    this.event(windowId, 'snapshot', this.filter, this.samples, this.style, false);
    this.result(windowId, requestId, 'success');
  }

  private async deleteAll(windowId: string, requestId: string, filter: WritingFilter): Promise<void> {
    if (filter !== this.filter) return this.result(windowId, requestId, 'error', 'Writing samples changed before deletion could begin.');
    const { title, message, confirmLabel } = deleteAllConfirmation(filter);
    if (!(await this.deps.confirmDestructive(title, message, confirmLabel))) return this.result(windowId, requestId, 'canceled');
    try {
      const response = asRecord(await this.deps.api.deleteJson<unknown>(filter === 'all' ? '/user/writing-samples' : `/user/writing-samples?context_type=${filter}`));
      if (typeof response.success !== 'boolean' || typeof response.count !== 'number' || typeof response.message !== 'string') throw new Error('unreadable');
    } catch {
      return this.result(windowId, requestId, 'error', 'Failed to delete all samples.');
    }
    this.samples = [];
    this.event(windowId, 'snapshot', filter, [], this.style, false);
    this.result(windowId, requestId, 'success');
  }

  private async analyze(windowId: string, requestId: string, filter: WritingFilter): Promise<void> {
    if (filter !== this.filter) return this.result(windowId, requestId, 'error', 'Writing samples changed before analysis could begin.');
    if (filter === 'all') return this.result(windowId, requestId, 'error', 'Cannot analyze style for all contexts.');
    let profile: JsonRecord | null = null;
    try {
      profile = styleProfilePayload(asRecord(await this.deps.api.postJson<unknown>(`/user/style/analyze/${filter}?force_reanalysis=true`, undefined, 120_000)).profile);
    } catch {
      profile = null;
    }
    if (!profile) return this.result(windowId, requestId, 'error', 'Failed to analyze style.');
    this.style = profile;
    this.event(windowId, 'snapshot', filter, this.samples, profile, false);
    this.result(windowId, requestId, 'success');
  }
}
