import { describe, expect, it } from 'vitest';
import { BackendHttpError, type BackendApiClient } from '../backend/backendApiClient';
import { capabilityGroups, deleteModelInformativeText, formatFileSize, parseAvailableModels, parseModelSize, sortedGroupKeys } from './modelsCatalog';
import { ModelsSettingsPanel } from './modelsPanel';

const available = {
  Zeta: { variants: { z1: { name: 'Zeta One', size: '1GB', capabilities: ['reasoning'] } } },
  Qwen: {
    variants: {
      'qwen3-8b': { name: 'Qwen 8B', size: '4.5GB', capabilities: [3], handler: 'mlx', speed_rating: 7, recommended_ram: ' 16GB ', valid: true, path: '/m/q' },
      'qwen-asr': { name: 'ASR', size: '800MB', capabilities: [4] },
    },
  },
};

type Route = (body?: unknown) => unknown;

function harness(overrides: Record<string, Route> = {}, confirm = true) {
  const calls: string[] = [];
  const routes: Record<string, Route> = {
    'GET /models/available': () => available,
    'GET /settings/models': () => ({ settings: { local_vision_fallback_enabled: false, reasoning_fallback_model_id: 'Qwen-qwen3-8b', other: 1 } }),
    'GET /models/system-info': () => ({ totalRamGB: 32 }),
    ...overrides,
  };
  const handle = async (method: string, routePath: string, body?: unknown) => {
    calls.push(`${method} ${routePath}${body === undefined ? '' : ` ${JSON.stringify(body)}`}`);
    const route = routes[`${method} ${routePath}`];
    if (!route) throw new BackendHttpError(404, method, routePath, '{"detail":"Not Found"}');
    return route(body);
  };
  const lines: Array<(line: string) => void> = [];
  const api = {
    getJson: (p: string) => handle('GET', p),
    postJson: (p: string, body?: unknown) => handle('POST', p, body),
    putJson: (p: string, body?: unknown) => handle('PUT', p, body),
    deleteJson: (p: string) => handle('DELETE', p),
    streamLines: (p: string, onLine: (line: string) => void) => {
      calls.push(`STREAM ${p}`);
      lines.push(onLine);
      return new Promise<void>(() => {});
    },
  } as unknown as BackendApiClient;
  const events: Array<Record<string, unknown>> = [];
  const confirmations: string[] = [];
  const panel = new ModelsSettingsPanel({
    api,
    emit: (_w, _h, event) => void events.push(event),
    confirmDestructive: async (title, message) => {
      confirmations.push(`${title}|${message}`);
      return confirm;
    },
    sleep: () => new Promise(() => {}),
  });
  return { panel, calls, events, routes, confirmations, lines };
}

const results = (events: Array<Record<string, unknown>>) => events.filter((e) => e.type === 'intentResult');
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('models catalog', () => {
  it('parses sizes in decimal units', () => {
    expect(parseModelSize('4.5GB')).toBe(4_500_000_000);
    expect(parseModelSize('800mb')).toBe(800_000_000);
    expect(parseModelSize('1234')).toBe(1234);
    expect(parseModelSize('large')).toBeNull();
  });

  it('decodes the registry, maps numeric capabilities, and fails on malformed variants', () => {
    const groups = parseAvailableModels(available);
    const qwen = groups.get('Qwen') ?? [];
    expect(qwen.map((m) => m.name)).toEqual(['ASR', 'Qwen 8B']);
    expect(qwen[1]).toMatchObject({ id: 'Qwen-qwen3-8b', capabilities: ['reasoning'], status: { kind: 'available', path: '/m/q' }, size: 4_500_000_000 });
    expect(qwen[0].capabilities).toEqual(['transcription']);
    expect(() => parseAvailableModels({ Q: { variants: { a: { name: 'A' } } } })).toThrow();
    expect(() => parseAvailableModels({ Q: { variants: { a: { name: 'A', size: '1GB', capabilities: [true] } } } })).toThrow();
  });

  it('orders providers and builds wire items like the payload builder', () => {
    expect(sortedGroupKeys(['Zeta', 'Anthropic', 'Qwen', 'Alpha'])).toEqual(['Qwen', 'Anthropic', 'Alpha', 'Zeta']);
    const groups = capabilityGroups(parseAvailableModels(available), 'reasoning', new Map(), new Map());
    expect(groups.map((g) => g.provider)).toEqual(['Qwen', 'Zeta']);
    expect((groups[0].models as unknown[])[0]).toMatchObject({ format: 'MLX', speedRating: 7, recommendedRam: '16GB', statusKind: 'available' });
  });

  it('formats the delete confirmation like ByteCountFormatter', () => {
    expect(formatFileSize(4_500_000_000)).toBe('4.5 GB');
    expect(formatFileSize(800_000_000)).toBe('800 MB');
    expect(deleteModelInformativeText(4_500_000_000)).toContain('This will free up approximately 4.5 GB.');
    expect(deleteModelInformativeText(null)).not.toContain('free up');
  });
});

describe('ModelsSettingsPanel', () => {
  it('sends an init with groups, fallbacks and device memory', async () => {
    const h = harness();
    await h.panel.handleReady('w');
    expect(h.events[0]).toMatchObject({ type: 'init', isLoadingModels: false, reasoningFallbackEnabled: true, reasoningFallbackModelId: 'Qwen-qwen3-8b', deviceMemoryGb: 32, isLocalVisionFallbackModelInstalled: false });
    expect((h.events[0].transcriptionGroups as unknown[]).length).toBe(1);
  });

  it('reports a load error when the registry cannot be read', async () => {
    const h = harness({ 'GET /models/available': () => ({ Q: 'bad' }) });
    await h.panel.handleReady('w');
    expect(h.events).toEqual([{ type: 'loadError', message: 'Failed to load model settings.' }]);
  });

  it('starts a download, polls progress, and streams its log', async () => {
    const h = harness({
      'POST /models/download': () => ({ status: 'success' }),
      'GET /models/predefined/Qwen/qwen-asr/download/progress': () => ({ progress: 0.25, status: 'downloading', total_downloaded: 200, total_size: 800, current_file: 'a.bin' }),
    });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestDownloadModel', requestId: 'r1', modelId: 'Qwen-qwen-asr' });
    expect(results(h.events)[0]).toMatchObject({ requestId: 'r1', status: 'success' });
    await flush();
    await flush();
    expect(h.calls).toContain('POST /models/download {"request":{"model_type":"Qwen","variant":"qwen-asr"}}');
    await new Promise((resolve) => setTimeout(resolve, 250));
    const snapshot = h.events.filter((e) => e.type === 'snapshot').at(-1);
    const asr = ((snapshot?.transcriptionGroups as Array<{ models: Array<Record<string, unknown>> }>)[0].models)[0];
    expect(asr).toMatchObject({ statusKind: 'downloading', progress: 0.25, totalDownloaded: 200, totalSize: 800, currentFile: 'a.bin' });
    expect(h.calls).toContain('STREAM /models/predefined/Qwen/qwen-asr/logs');
    h.lines[0]('data: {"log":"Fetching a.bin"}');
    h.lines[0]('event: ping');
    expect(h.events.filter((e) => e.type === 'downloadLogLine')).toEqual([{ type: 'downloadLogLine', modelId: 'Qwen-qwen-asr', message: 'Fetching a.bin' }]);
    h.panel.handleSettingsClosed();
  });

  it('shows a failed download request on the row', async () => {
    const h = harness({ 'POST /models/download': () => { throw new BackendHttpError(507, 'POST', '/models/download', '{"detail":"Not enough disk space"}'); } });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestDownloadModel', requestId: 'r1', modelId: 'Zeta-z1' });
    await new Promise((resolve) => setTimeout(resolve, 250));
    const snapshot = h.events.filter((e) => e.type === 'snapshot').at(-1);
    const zeta = (snapshot?.reasoningGroups as Array<{ provider: string; models: Array<Record<string, unknown>> }>).find((g) => g.provider === 'Zeta')?.models[0];
    expect(zeta).toMatchObject({ statusKind: 'error', errorMessage: 'Not enough disk space' });
    h.panel.handleSettingsClosed();
  });

  it('confirms deletes, reports canceling, and refreshes the row after deleting', async () => {
    const canceled = harness({}, false);
    await canceled.panel.handleReady('w');
    await canceled.panel.handleIntent('w', 'b', { type: 'requestDeleteModel', requestId: 'r1', modelId: 'Qwen-qwen3-8b' });
    expect(canceled.confirmations[0]).toMatch(/^Delete "Qwen 8B"\?\|Model files will be removed from disk\. This will free up approximately 4\.5 GB\./);
    expect(results(canceled.events)[0]).toEqual({ type: 'intentResult', requestId: 'r1', status: 'canceled' });

    const h = harness({
      'DELETE /models/predefined/Qwen/qwen3-8b': () => ({ status: 'success' }),
      'GET /models/predefined/Qwen/qwen3-8b/status': () => ({ is_downloaded: false }),
      'GET /models/predefined/Qwen/qwen3-8b/size': () => ({ size: 0 }),
    });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestDeleteModel', requestId: 'r2', modelId: 'Qwen-qwen3-8b' });
    expect(results(h.events)[0]).toMatchObject({ requestId: 'r2', status: 'success' });
    const qwen = (h.events.at(-2)?.reasoningGroups as Array<{ models: Array<Record<string, unknown>> }>)[0].models[0];
    expect(qwen).toMatchObject({ statusKind: 'downloadable', size: 0 });
  });

  it('writes the whole model settings object for a fallback change and rejects unknown models', async () => {
    const h = harness({ 'PUT /settings/models': () => ({ status: 'success' }) });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestUpdateReasoningFallback', requestId: 'r1', enabled: false, modelId: 'Zeta-z1' });
    expect(h.calls).toContain('PUT /settings/models {"local_vision_fallback_enabled":false,"reasoning_fallback_model_id":"Zeta-z1","other":1,"reasoning_fallback_enabled":false}');
    expect(h.events.at(-2)).toMatchObject({ type: 'snapshot', reasoningFallbackEnabled: false, reasoningFallbackModelId: 'Zeta-z1' });
    await h.panel.handleIntent('w', 'b', { type: 'requestCancelDownload', requestId: 'r2', modelId: 'missing' });
    expect(results(h.events)[1]).toMatchObject({ status: 'error', message: 'This model is no longer available.' });
  });
});
