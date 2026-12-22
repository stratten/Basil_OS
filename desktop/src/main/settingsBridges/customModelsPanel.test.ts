import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BackendHttpError, type BackendApiClient } from '../backend/backendApiClient';
import { customModelRequestBody, CustomModelsSettingsPanel, hfProbeEvent, localPickError, parseCustomModels } from './customModelsPanel';

const list = {
  models: {
    'my-gguf': { display_name: 'Zed Local', handler: 'local_gguf', download_url: 'https://hf/x.gguf' },
    'my-api': { display_name: 'alpha api', handler: 'openai_compatible', base_url: 'http://localhost:1234', requires_auth: true },
    bare: {},
  },
};

type Route = (body?: unknown) => unknown;

function harness(overrides: Record<string, Route> = {}, picked: string | null = null) {
  const calls: string[] = [];
  const routes: Record<string, Route> = { 'GET /models/custom': () => list, ...overrides };
  const handle = async (method: string, routePath: string, body?: unknown) => {
    calls.push(`${method} ${routePath}${body === undefined ? '' : ` ${JSON.stringify(body)}`}`);
    const route = routes[`${method} ${routePath}`];
    if (!route) throw new BackendHttpError(404, method, routePath, '{"detail":"Not Found"}');
    return route(body);
  };
  const api = {
    getJson: (p: string) => handle('GET', p),
    postJson: (p: string, body?: unknown) => handle('POST', p, body),
    putJson: (p: string, body?: unknown) => handle('PUT', p, body),
    deleteJson: (p: string) => handle('DELETE', p),
  } as unknown as BackendApiClient;
  const events: Array<Record<string, unknown>> = [];
  const panel = new CustomModelsSettingsPanel({ api, emit: (_w, _h, event) => void events.push(event), pickLocalPath: async () => picked, sleep: () => new Promise((resolve) => setTimeout(resolve, 1)) });
  return { panel, calls, events, routes };
}

const results = (events: Array<Record<string, unknown>>) => events.filter((e) => e.type === 'intentResult');

describe('custom models parsing', () => {
  it('fills Swift defaults and sorts API models before local ones', () => {
    const models = parseCustomModels(list);
    expect(models.map((m) => m.modelId)).toEqual(['my-api', 'bare', 'my-gguf']);
    expect(models[1]).toMatchObject({ displayName: 'bare', handler: 'openai_compatible', contextWindow: 4096, capabilities: ['reasoning'], features: [] });
    expect(() => parseCustomModels({ models: { x: { context_window: 'big' } } })).toThrow();
  });

  it('derives the key name and drops the key when auth is off', () => {
    const base = { displayName: 'A', handler: 'openai_compatible', contextWindow: 8192, maxOutputTokens: 1024, features: [], apiKey: 'secret', baseUrl: null };
    expect(customModelRequestBody({ ...base, requiresAuth: true }, 'a', true)).toMatchObject({ model_id: 'a', api_key_name: 'custom_a', api_key: 'secret', capabilities: ['reasoning'] });
    const noAuth = customModelRequestBody({ ...base, requiresAuth: false }, 'a', false);
    expect(noAuth).not.toHaveProperty('api_key');
    expect(noAuth).not.toHaveProperty('model_id');
    expect(noAuth).not.toHaveProperty('base_url');
  });

  it('maps a probe and checks picked paths', () => {
    expect(hfProbeEvent({ repo_id: 'org/m', gguf_files: [{ name: 'm.gguf', size_bytes: 5, size_human: '5 B' }], safetensor_files: [], mlx_repo: true })).toMatchObject({ repoId: 'org/m', ggufFiles: [{ name: 'm.gguf', sizeBytes: 5 }], mlxRepo: true, modelMetadata: null });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-custom-'));
    const gguf = path.join(dir, 'm.gguf');
    fs.writeFileSync(gguf, 'x');
    expect(localPickError(gguf, false)).toBeNull();
    expect(localPickError(dir, false)).toBe('Selected file is not a GGUF file.');
    expect(localPickError(gguf, true)).toBe('Selected item is not a folder.');
    expect(localPickError(path.join(dir, 'gone'), true)).toBe('Selected folder does not exist.');
  });
});

describe('CustomModelsSettingsPanel', () => {
  it('sends an init with summaries that flag models needing a download', async () => {
    const h = harness();
    await h.panel.handleReady('w');
    const local = (h.events[0].models as Array<Record<string, unknown>>).find((m) => m.modelId === 'my-gguf');
    expect(local).toMatchObject({ isLocal: true, needsDownload: true });
  });

  it('creates a model and reports the backend detail on failure', async () => {
    const h = harness({ 'POST /models/custom': () => { throw new BackendHttpError(409, 'POST', '/models/custom', '{"detail":"Model already exists"}'); } });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestCreateModel', requestId: 'r0', modelId: '' });
    expect(results(h.events)[0]).toMatchObject({ status: 'error', message: 'Malformed create-model request.' });
    await h.panel.handleIntent('w', 'b', { type: 'requestCreateModel', requestId: 'r1', modelId: 'n', displayName: 'N', handler: 'local_gguf', contextWindow: 4096, maxOutputTokens: 512, requiresAuth: false, features: [] });
    expect(results(h.events)[1]).toMatchObject({ status: 'error', message: 'Model already exists' });
  });

  it('confirms deletion from the reloaded list', async () => {
    const h = harness({ 'DELETE /models/custom/bare?delete_files=true&clear_hf_cache=false': () => ({ status: 'success' }) });
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestDeleteModel', requestId: 'r1', modelId: 'bare', deleteFiles: true, clearHFCache: false });
    expect(results(h.events)[0]).toMatchObject({ status: 'error', message: 'Failed to delete the model.' });
    h.routes['GET /models/custom'] = () => ({ models: {} });
    await h.panel.handleIntent('w', 'b', { type: 'requestDeleteModel', requestId: 'r2', modelId: 'bare', deleteFiles: true, clearHFCache: false });
    expect(results(h.events)[1]).toMatchObject({ requestId: 'r2', status: 'success' });
  });

  it('pushes download progress while the download request runs', async () => {
    let finish: (value: unknown) => void = () => {};
    const h = harness({
      'POST /models/custom/my-gguf/download': () => new Promise((resolve) => { finish = resolve; }),
      'GET /models/custom/my-gguf/download/progress': () => ({ model_id: 'my-gguf', progress: 0.5, status: 'downloading' }),
    });
    await h.panel.handleReady('w');
    const pending = h.panel.handleIntent('w', 'b', { type: 'requestDownloadModel', requestId: 'r1', modelId: 'my-gguf', filename: 'x.gguf' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.events.filter((e) => e.type === 'downloadProgress')).toEqual([{ type: 'downloadProgress', modelId: 'my-gguf', progress: 0.5, status: 'downloading' }]);
    finish({ success: false, message: 'Failed', error: 'Disk full' });
    await pending;
    expect(results(h.events)[0]).toMatchObject({ status: 'error', message: 'Disk full' });
  });

  it('answers connection tests and picks', async () => {
    const h = harness({ 'POST /models/custom/connection-test': (body) => ({ success: true, message: JSON.stringify(body) }) }, '/does/not/exist.gguf');
    await h.panel.handleReady('w');
    await h.panel.handleIntent('w', 'b', { type: 'requestTestConnection', requestId: 'r1', handler: 'openai_compatible', baseUrl: 'http://x', modelIdentifier: 'm' });
    expect(h.events.at(-1)).toEqual({ type: 'connectionTestResult', requestId: 'r1', success: true, message: '{"handler":"openai_compatible","base_url":"http://x","model_identifier":"m","requires_auth":false}' });
    await h.panel.handleIntent('w', 'b', { type: 'requestPickLocalFile', requestId: 'r2' });
    expect(h.events.at(-1)).toEqual({ type: 'localFilePickError', requestId: 'r2', message: 'Selected file does not exist.' });
  });
});
