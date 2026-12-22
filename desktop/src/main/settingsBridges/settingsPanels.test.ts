import { describe, expect, it } from 'vitest';
import { BackendHttpError, type BackendApiClient } from '../backend/backendApiClient';
import { ActivityCaptureSettingsPanel, closestFrequencyMinutes, formatBytes } from './activityCapturePanel';
import { ApiModelSettingsPanels, cloudOutcome, cloudSettingsPatch, parseReasoningProviders } from './apiModelPanels';
import { BrowserAutomationSettingsPanel } from './browserAutomationPanel';
import { MeetingDetectionSettingsPanel } from './meetingDetectionPanel';
import { ProactiveSuggestionsSettingsPanel } from './proactiveSuggestionsPanel';

type Call = { method: string; path: string; body?: unknown };
type Route = (call: Call) => unknown;

function fakeApi(routes: Record<string, Route>): { api: BackendApiClient; calls: Call[] } {
  const calls: Call[] = [];
  const handle = async (method: string, path: string, body?: unknown) => {
    const call = { method, path, body };
    calls.push(call);
    const route = routes[`${method} ${path}`];
    if (!route) throw new BackendHttpError(404, method, path, '{"detail":"Not Found"}');
    return route(call);
  };
  const api = {
    getJson: (path: string) => handle('GET', path),
    putJson: (path: string, body: unknown) => handle('PUT', path, body),
    postJson: (path: string, body?: unknown) => handle('POST', path, body),
    deleteJson: (path: string) => handle('DELETE', path),
    requestRaw: async (method: string, path: string, body?: unknown) => {
      try {
        return { status: 200, data: await handle(method, path, body) };
      } catch (error) {
        return { status: error instanceof BackendHttpError ? error.status : 500, data: { detail: 'Not Found' } };
      }
    },
  } as unknown as BackendApiClient;
  return { api, calls };
}

function recorder() {
  const events: Array<{ handler: string; event: Record<string, unknown> }> = [];
  return { events, emit: (_windowId: string, handler: string, event: Record<string, unknown>) => void events.push({ handler, event }) };
}

describe('cloud transcription', () => {
  it('accepts only known patch keys and values', () => {
    expect(cloudSettingsPatch({ enabled: true, provider: 'deepgram', connection: 'own_key' })).toEqual({ enabled: true, provider: 'deepgram', connection: 'own_key' });
    expect(cloudSettingsPatch({ provider: 'whisper' })).toBeNull();
    expect(cloudSettingsPatch({ enabled: 'yes' })).toBeNull();
    expect(cloudSettingsPatch({ other: 1 })).toBeNull();
    expect(cloudSettingsPatch([])).toBeNull();
  });

  it('reads the backend detail from failures', () => {
    expect(cloudOutcome(400, { detail: 'Bad key' })).toEqual({ ok: false, message: 'Bad key' });
    expect(cloudOutcome(422, {})).toEqual({ ok: false, message: 'Basil did not accept that value. Check it and try again.' });
    expect(cloudOutcome(500, null)).toEqual({ ok: false, message: 'The cloud transcription request failed (status 500).' });
    expect(cloudOutcome(200, null)).toEqual({ ok: false, message: 'Basil returned a response that could not be read.' });
  });

  it('runs intents in order and reports the check result', async () => {
    const { api, calls } = fakeApi({
      'PUT /meetings/cloud-transcription/settings': () => ({ enabled: true }),
      'POST /meetings/cloud-transcription/check': () => ({ ok: false, message: 'Key rejected' }),
    });
    const { events, emit } = recorder();
    const panels = new ApiModelSettingsPanels({ api, emit });
    await Promise.all([
      panels.handleIntent('w', 'basilCloudTranscriptionBridge', { type: 'requestUpdateSettings', requestId: 'a', patch: { enabled: true } }),
      panels.handleIntent('w', 'basilCloudTranscriptionBridge', { type: 'requestCheck', requestId: 'b', provider: 'deepgram' }),
    ]);
    expect(calls.map((call) => call.path)).toEqual(['/meetings/cloud-transcription/settings', '/meetings/cloud-transcription/check']);
    expect(events.map((entry) => entry.event)).toEqual([
      { type: 'state', state: { enabled: true } },
      { type: 'intentResult', requestId: 'a', status: 'success' },
      { type: 'intentResult', requestId: 'b', status: 'error', message: 'Key rejected' },
    ]);
  });
});

describe('reasoning API models', () => {
  it('orders providers by id and models by model_order, keeping the local key source across refreshes', () => {
    const raw = {
      settings: { use_api_models: true },
      api_models: {
        openai: { enabled: true, using_own_api_key: false, has_key: false, model_order: ['b', 'a'], models: { a: { display_name: 'A', enabled: true, capabilities: ['Reasoning', 'audio'] }, b: { name: 'B', enabled: false, capabilities: [] } } },
        anthropic: { enabled: false, using_own_api_key: true, has_key: true, models: {} },
      },
    };
    const first = parseReasoningProviders(raw, []);
    expect(first.useApiModels).toBe(true);
    expect(first.providers.map((p) => p.id)).toEqual(['anthropic', 'openai']);
    expect(first.providers[1].models.map((m) => [m.id, m.name, m.capabilities])).toEqual([['b', 'B', []], ['a', 'A', ['reasoning']]]);
    first.providers[1].localUsingOwnApiKey = true;
    expect(parseReasoningProviders(raw, first.providers).providers[1].localUsingOwnApiKey).toBe(true);
  });

  it('refuses to enable a model for an own-key provider with no key', async () => {
    const settings = { settings: { use_api_models: true }, api_models: { openai: { enabled: true, using_own_api_key: true, has_key: false, models: { m: { enabled: false, capabilities: [] } } } } };
    const { api, calls } = fakeApi({ 'GET /settings/api_models': () => settings });
    const { events, emit } = recorder();
    const panels = new ApiModelSettingsPanels({ api, emit });
    await panels.handleReady('w', 'basilReasoningApiModelsBridge');
    await panels.handleIntent('w', 'basilReasoningApiModelsBridge', { type: 'requestToggleModel', requestId: 'r', providerId: 'openai', modelId: 'm', enabled: true });
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
    expect(events.at(-1)?.event).toEqual({ type: 'intentResult', requestId: 'r', status: 'error', message: 'You need to set an API key for Openai before enabling models' });
  });

  it('saves a validated key and switches the provider to it', async () => {
    const { api, calls } = fakeApi({
      'GET /settings/api_models': () => ({ settings: { use_api_models: true }, api_models: { openai: { enabled: true, using_own_api_key: false, has_key: false, models: {} } } }),
      'POST /settings/api_models/api_keys/test': () => ({ provider: 'openai', valid: true, details: { api_validated: true } }),
      'POST /settings/api_models/api_keys': () => ({}),
      'PUT /settings/api_models/api_providers/openai': () => ({}),
    });
    const { events, emit } = recorder();
    const panels = new ApiModelSettingsPanels({ api, emit });
    await panels.handleReady('w', 'basilReasoningApiModelsBridge');
    await panels.handleIntent('w', 'basilReasoningApiModelsBridge', { type: 'requestSaveApiKey', requestId: 'k', providerId: 'openai', key: 'sk-test' });
    expect(calls.find((call) => call.path === '/settings/api_models/api_providers/openai')?.body).toEqual({ enabled: true, use_own_api_key: true });
    expect(events.at(-1)?.event).toEqual({ type: 'intentResult', requestId: 'k', status: 'success', message: 'API key validated (API validation) and saved successfully' });
  });
});

describe('transcription API models', () => {
  it('reports the catalog with enabled flags and rejects an empty key', async () => {
    const { api } = fakeApi({
      'GET /settings/api_models/transcription': () => ({ api_transcription_models_enabled: true, models: [{ id: 'openai-whisper-1' }], providers: { openai: { enabled: true, has_key: true } } }),
      'GET /settings/models': () => ({ settings: {} }),
    });
    const { events, emit } = recorder();
    const panels = new ApiModelSettingsPanels({ api, emit });
    await panels.handleReady('w', 'basilTranscriptionApiModelsBridge');
    const init = events[0].event;
    expect(init).toMatchObject({ type: 'init', protocolVersion: 1, useApiTranscriptionModels: true, openaiEnabled: true, openaiHasKey: true });
    expect((init.models as Array<{ id: string; enabled: boolean }>).map((m) => [m.id, m.enabled])).toEqual([['openai-whisper-1', true], ['openai-gpt-4o-transcribe', false], ['openai-gpt-4o-mini-transcribe', false]]);
    await panels.handleIntent('w', 'basilTranscriptionApiModelsBridge', { type: 'requestSaveApiKey', requestId: 'e', key: '' });
    expect(events.at(-1)?.event).toEqual({ type: 'intentResult', requestId: 'e', status: 'error', message: 'API key cannot be empty.' });
  });
});

describe('browser automation', () => {
  it('validates enum values and judges success from the update', async () => {
    let stored = { sensitive_fill_policy: 'never', approved_sensitive_fill_domains: [{ domain: 'a.com', use_count: 2, allow_sensitive_fill: true }] };
    const { api, calls } = fakeApi({
      'GET /settings/browser-automation': () => ({ settings: stored }),
      'PUT /settings/browser-automation': (call) => {
        stored = { ...stored, ...(call.body as object) };
        return { updated_settings: stored };
      },
    });
    const { events, emit } = recorder();
    const panel = new BrowserAutomationSettingsPanel({ api, emit });
    await panel.handleReady('w');
    expect((events[0].event.settings as Record<string, unknown>).approvedSensitiveFillDomains).toEqual([{ domain: 'a.com', createdAt: '', lastUsed: '', useCount: 2, allowSensitiveFill: true }]);
    await panel.handleIntent('w', 'basilBrowserAutomationSettingsBridge', { type: 'requestUpdateSensitiveFillPolicy', requestId: 'x', policy: 'sometimes' });
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0);
    await panel.handleIntent('w', 'basilBrowserAutomationSettingsBridge', { type: 'requestUpdateSensitiveFillPolicy', requestId: 'y', policy: 'ask_every_time' });
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ sensitive_fill_policy: 'ask_every_time' });
    expect(events.at(-1)?.event).toEqual({ type: 'intentResult', requestId: 'y', status: 'success' });
  });
});

describe('meeting detection', () => {
  it('normalizes, de-duplicates, and resolves excluded apps', async () => {
    let stored: Record<string, unknown> = { enabled: true, mode: 'prompt', excluded_bundle_ids: ['us.zoom.xos.helper', 'us.zoom.xos'] };
    const { api, calls } = fakeApi({
      'GET /settings/meeting-detection': () => ({ settings: stored }),
      'PUT /settings/meeting-detection': (call) => {
        stored = { ...stored, ...(call.body as object) };
        return { updated_settings: stored };
      },
    });
    const { events, emit } = recorder();
    const helper = async (method: string, params: Record<string, unknown>) => (method === 'apps.resolve' ? { apps: (params.bundleIds as string[]).map((id) => ({ bundleId: id, name: id, iconDataUrl: null })) } : { apps: [] });
    let changed = 0;
    const panel = new MeetingDetectionSettingsPanel({ api, emit, forwardToNativeHelper: helper, onSettingsChanged: () => void changed++ });
    await panel.handleReady('w');
    expect(events[0].event).toMatchObject({ type: 'init', protocolVersion: 1, excludedApps: [{ bundleId: 'us.zoom.xos', name: 'us.zoom.xos', iconDataUrl: null }], requiredBundleIds: ['com.stratten.basil'] });
    await panel.handleIntent('w', 'basilMeetingDetectionSettingsBridge', { type: 'requestAddExcludedBundleId', requestId: 'a', bundleId: 'us.zoom.xos' });
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0);
    await panel.handleIntent('w', 'basilMeetingDetectionSettingsBridge', { type: 'requestAddExcludedBundleId', requestId: 'b', bundleId: 'com.tinyspeck.slackmacgap.helper' });
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ excluded_bundle_ids: ['us.zoom.xos', 'com.tinyspeck.slackmacgap'] });
    expect(changed).toBe(1);
    await panel.handleIntent('w', 'basilMeetingDetectionSettingsBridge', { type: 'requestUpdateMode', requestId: 'm', mode: 'record_everything' });
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
  });

  it('reports a failed update with its message', async () => {
    const { api } = fakeApi({ 'GET /settings/meeting-detection': () => ({ settings: {} }) });
    const { events, emit } = recorder();
    const panel = new MeetingDetectionSettingsPanel({ api, emit, forwardToNativeHelper: async () => ({ apps: [] }), onSettingsChanged: () => {} });
    await panel.handleReady('w');
    await panel.handleIntent('w', 'basilMeetingDetectionSettingsBridge', { type: 'requestUpdatePollSeconds', requestId: 'p', pollSeconds: 5000 });
    expect(events.at(-1)?.event).toEqual({ type: 'intentResult', requestId: 'p', status: 'error', message: 'Error updating Meeting/Call Detection poll interval: Not Found' });
  });
});

describe('activity capture', () => {
  it('maps frequencies to picker options and formats sizes like ByteCountFormatter', () => {
    expect(closestFrequencyMinutes(0.4)).toBe(0.5);
    expect(closestFrequencyMinutes(4)).toBe(5);
    expect(closestFrequencyMinutes(60)).toBe(10);
    expect(formatBytes(0)).toBe('Zero KB');
    expect(formatBytes(512)).toBe('512 bytes');
    expect(formatBytes(12_345)).toBe('12 KB');
    expect(formatBytes(12_345_678)).toBe('12.3 MB');
  });

  it('cancels a destructive clear when the person declines, and sends the full body on updates', async () => {
    const settings = { enabled: false, frequency_minutes: 2, processing_model: 'm', processing_mode: 'realtime', scheduled_processing_time: '03:15', processing_max_records: 10, max_file_age_days: 30, max_storage_mb: 500, auto_cleanup_enabled: false, excluded_bundle_ids: [] };
    const { api, calls } = fakeApi({
      'GET /settings/activity-capture': () => ({ settings }),
      'PUT /settings/activity-capture': (call) => ({ updated_settings: { ...settings, ...(call.body as object) } }),
      'GET /activity-capture/processing/progress': () => ({ active: false }),
    });
    const { events, emit } = recorder();
    const eligibility: number[][] = [];
    const panel = new ActivityCaptureSettingsPanel({
      api, emit, forwardToNativeHelper: async () => ({ apps: [] }), onEnabledChanged: () => {},
      services: () => ({ captureActiveWindow: async () => { throw new Error('unused'); }, applyEligibilitySettings: (idle, grace) => void eligibility.push([idle, grace]), confirmDestructive: async () => false }),
    });
    await panel.handleReady('w');
    expect(events.find((entry) => entry.event.type === 'init')?.event.settings).toMatchObject({ frequencySeconds: 120, scheduledProcessingTime: '03:15', idleThresholdSeconds: 120, postWakeGraceSeconds: 5 });
    await panel.handleIntent('w', 'basilActivityCaptureSettingsBridge', { type: 'requestClearAllCaptures', requestId: 'c' });
    expect(events.at(-1)?.event).toEqual({ type: 'intentResult', requestId: 'c', status: 'canceled' });
    await panel.handleIntent('w', 'basilActivityCaptureSettingsBridge', { type: 'requestUpdateIdleThresholdSeconds', requestId: 'i', idleThresholdSeconds: 300 });
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ enabled: false, frequency_minutes: 2, processing_model: 'm', processing_mode: 'realtime', scheduled_processing_time: '03:15', processing_max_records: 10, max_file_age_days: 30, max_storage_mb: 500, auto_cleanup_enabled: false, idle_threshold_seconds: 300, post_wake_grace_seconds: 5 });
    expect(eligibility.at(-1)).toEqual([300, 5]);
    expect(events.at(-1)?.event).toEqual({ type: 'intentResult', requestId: 'i', status: 'success', message: 'Idle capture threshold updated' });
  });
});

describe('proactive suggestions', () => {
  it('turning off a capability also clears its auto-execute flag', async () => {
    let stored: Record<string, unknown> = { enabled: true, evaluation_model: 'local-a', enabled_capabilities: ['assistant_session', 'email'], auto_execute_capabilities: ['email'] };
    const { api, calls } = fakeApi({
      'GET /models/installed': () => ({ llm: { variants: { a: { model_id: 'local-a', name: 'Local A', capabilities: ['reasoning'], valid: true } } } }),
      'GET /settings/api_models/reasoning': () => ({ models: [], api_models_enabled: false }),
      'GET /settings/ambient-suggestions': () => ({ settings: stored }),
      'PUT /settings/ambient-suggestions': (call) => {
        stored = { ...stored, ...(call.body as object) };
        return { updated_settings: stored };
      },
    });
    const { events, emit } = recorder();
    const panel = new ProactiveSuggestionsSettingsPanel({ api, emit, onSettingsChanged: () => {} });
    await panel.handleReady('w');
    expect(events[0].event).toMatchObject({ type: 'init', settings: { selectedEvaluationModelIsUnavailable: false, localModels: [{ id: 'local-a', isLocal: true }] } });
    await panel.handleIntent('w', 'basilProactiveSuggestionsSettingsBridge', { type: 'requestUpdateEnabledCapability', requestId: 'c', capability: 'email', enabled: false });
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ enabled_capabilities: ['assistant_session'] });
    expect(events.at(-2)?.event).toMatchObject({ settings: { autoExecuteCapabilities: ['email'] } });
  });
});
