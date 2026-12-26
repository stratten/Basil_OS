import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BackendHttpError, type BackendApiClient } from '../backend/backendApiClient';
import { formattedDuration, historyQueryPath, parseTranscriptionRecord, recordPayload, TranscriptionHistoryPanel } from './transcriptionHistoryPanel';

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  timestamp: '2026-12-01T10:00:00',
  transcription_text: `text ${id}`,
  model_name: 'parakeet',
  audio_file_path: `/a/${id}.wav`,
  language: 'en',
  was_edited: false,
  duration_seconds: 65.9,
  ...extra,
});

function harness(routes: Record<string, (body?: unknown) => unknown>, helper: (method: string, params: Record<string, unknown>) => unknown = () => ({})) {
  const calls: string[] = [];
  const helperCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const handle = async (method: string, routePath: string, body?: unknown) => {
    calls.push(`${method} ${routePath}`);
    const route = routes[`${method} ${routePath}`];
    if (!route) throw new BackendHttpError(404, method, routePath, '{"detail":"Not Found"}');
    return route(body);
  };
  const api = {
    getJson: (p: string) => handle('GET', p),
    postJson: (p: string, body?: unknown) => handle('POST', p, body),
    deleteJson: (p: string) => handle('DELETE', p),
    getBytes: async (p: string) => Buffer.from(String(await handle('GET', p))),
  } as unknown as BackendApiClient;
  const events: Array<Record<string, unknown>> = [];
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-history-'));
  const panel = new TranscriptionHistoryPanel({
    api,
    emit: (_w, _h, event) => void events.push(event),
    forwardToNativeHelper: async (method, params) => {
      helperCalls.push({ method, params });
      return helper(method, params);
    },
    tempDirectory,
  });
  return { panel, calls, events, helperCalls, tempDirectory };
}

const baseRoutes = {
  'GET /models/installed': () => ({}),
  'GET /settings/api_models/transcription': () => ({ models: [] }),
  'GET /settings/models': () => ({ settings: { transcription_model: 'parakeet' } }),
  'GET /transcription/history?limit=50&days=7': () => ({ success: true, transcriptions: [row('a'), row('b', { status: 'failed', error_message: 'offline' })] }),
};

describe('transcription history parsing', () => {
  it('decodes rows like the Swift record', () => {
    expect(parseTranscriptionRecord(row('a'))?.id).toBe('a');
    expect(parseTranscriptionRecord({ ...row('a'), was_edited: undefined })).toBeNull();
    expect(formattedDuration(65.9)).toBe('1:05');
    expect(formattedDuration(null)).toBe('Unknown');
    const edited = recordPayload(parseTranscriptionRecord(row('e', { was_edited: true, edited_text: 'fixed', last_transcribed_at: '2026-12-01T10:00:00' }))!);
    expect(edited).toMatchObject({ displayText: 'fixed', lastTranscribedAt: null, status: 'completed' });
  });

  it('builds the list and search paths', () => {
    expect(historyQueryPath('', 7)).toBe('/transcription/history?limit=50&days=7');
    expect(historyQueryPath('', null)).toBe('/transcription/history?limit=50');
    expect(historyQueryPath('a & b', 1)).toBe('/transcription/search?query=a+%26+b&days=1&limit=50');
  });
});

describe('TranscriptionHistoryPanel', () => {
  it('sends init with rows, models, and time frames', async () => {
    const h = harness(baseRoutes);
    await h.panel.handleReady('settings');
    const init = h.events.find((event) => event.type === 'init')!;
    expect(init).toMatchObject({ protocolVersion: 1, timeFrameId: 'week', isLoading: false, error: null });
    expect((init.transcriptions as unknown[]).length).toBe(2);
    expect((init.timeFrameOptions as unknown[]).length).toBe(4);
  });

  it('reports an unreadable list as a load failure', async () => {
    const h = harness({ ...baseRoutes, 'GET /transcription/history?limit=50&days=7': () => ({ success: true, transcriptions: [{ id: 'x' }] }) });
    await h.panel.handleReady('settings');
    expect(String(h.events.find((event) => event.type === 'init')!.error)).toContain('Failed to load transcriptions');
  });

  it('rejects an unknown time frame and a missing row', async () => {
    const h = harness(baseRoutes);
    await h.panel.handleReady('settings');
    await h.panel.handleIntent('settings', 'basilTranscriptionHistoryBridge', { type: 'requestSetTimeFrame', requestId: 'r1', timeFrameId: 'year' });
    await h.panel.handleIntent('settings', 'basilTranscriptionHistoryBridge', { type: 'requestDeleteTranscription', requestId: 'r2', transcriptionId: 'zzz' });
    const results = h.events.filter((event) => event.type === 'intentResult');
    expect(results).toEqual([
      { type: 'intentResult', requestId: 'r1', status: 'error', message: 'Unrecognized time frame.' },
      { type: 'intentResult', requestId: 'r2', status: 'error', message: 'This transcription is no longer available.' },
    ]);
  });

  it('deletes a row and removes it locally', async () => {
    const h = harness({ ...baseRoutes, 'DELETE /transcription/a': () => ({ success: true, message: 'Transcription a deleted successfully', error: null }) });
    await h.panel.handleReady('settings');
    await h.panel.handleIntent('settings', 'basilTranscriptionHistoryBridge', { type: 'requestDeleteTranscription', requestId: 'r', transcriptionId: 'a' });
    const snapshot = h.events.filter((event) => event.type === 'snapshot').pop()!;
    expect((snapshot.transcriptions as Array<{ id: string }>).map((t) => t.id)).toEqual(['b']);
    expect(h.events.pop()).toEqual({ type: 'intentResult', requestId: 'r', status: 'success' });
  });

  it('keeps the row and shows the backend reason when the backend answers 200 with success false', async () => {
    const h = harness({ ...baseRoutes, 'DELETE /transcription/a': () => ({ success: false, message: null, error: 'Transcription with ID a not found' }) });
    await h.panel.handleReady('settings');
    await h.panel.handleIntent('settings', 'basilTranscriptionHistoryBridge', { type: 'requestDeleteTranscription', requestId: 'r', transcriptionId: 'a' });
    const snapshot = h.events.filter((event) => event.type === 'snapshot').pop()!;
    expect((snapshot.transcriptions as Array<{ id: string }>).map((t) => t.id)).toEqual(['a', 'b']);
    expect(h.events.pop()).toEqual({ type: 'intentResult', requestId: 'r', status: 'error', message: 'Transcription with ID a not found' });
  });

  it('keeps the row and explains the failure when the delete response carries no success flag', async () => {
    const h = harness({ ...baseRoutes, 'DELETE /transcription/a': () => ({}) });
    await h.panel.handleReady('settings');
    await h.panel.handleIntent('settings', 'basilTranscriptionHistoryBridge', { type: 'requestDeleteTranscription', requestId: 'r', transcriptionId: 'a' });
    const snapshot = h.events.filter((event) => event.type === 'snapshot').pop()!;
    expect((snapshot.transcriptions as Array<{ id: string }>).map((t) => t.id)).toEqual(['a', 'b']);
    expect(h.events.pop()).toEqual({ type: 'intentResult', requestId: 'r', status: 'error', message: 'Basil could not delete this transcription.' });
  });

  describe('refreshing when a transcription arrives', () => {
    const ids = (event: Record<string, unknown> | undefined) => ((event?.transcriptions ?? []) as Array<{ id: string }>).map((t) => t.id);
    const lastSnapshot = (events: Array<Record<string, unknown>>) => events.filter((event) => event.type === 'snapshot').pop();

    it('adds a new row at the top without a loading state when a transcription completes', async () => {
      let rows = [row('a'), row('b')];
      const h = harness({ ...baseRoutes, 'GET /transcription/history?limit=50&days=7': () => ({ success: true, transcriptions: rows }) });
      await h.panel.handleReady('settings');
      rows = [row('new'), ...rows];
      h.events.length = 0;
      h.panel.handleBackendEvent('transcription_completed', { event: 'transcription_completed', data: 'hello' });
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(ids(lastSnapshot(h.events))).toEqual(['new', 'a', 'b']);
      expect(h.events.filter((event) => event.type === 'snapshot').every((event) => event.isLoading === false)).toBe(true);
    });

    it('refreshes on started and failed as well', async () => {
      let rows = [row('a')];
      const h = harness({ ...baseRoutes, 'GET /transcription/history?limit=50&days=7': () => ({ success: true, transcriptions: rows }) });
      await h.panel.handleReady('settings');
      rows = [row('p', { status: 'pending' }), ...rows];
      h.panel.handleBackendEvent('transcription_started', { event: 'transcription_started' });
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(ids(lastSnapshot(h.events))).toEqual(['p', 'a']);
      rows = [row('p', { status: 'failed', error_message: 'offline' }), row('a')];
      h.panel.handleBackendEvent('transcription_failed', { event: 'transcription_failed', data: 'offline' });
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(lastSnapshot(h.events)?.transcriptions).toMatchObject([{ id: 'p', status: 'failed' }, { id: 'a' }]);
    });

    it('does nothing before the page is ready and after Settings closes', async () => {
      const h = harness(baseRoutes);
      h.panel.handleBackendEvent('transcription_completed', { event: 'transcription_completed' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(h.calls).toEqual([]);
      await h.panel.handleReady('settings');
      h.panel.handleSettingsClosed();
      h.calls.length = 0;
      h.panel.handleBackendEvent('transcription_completed', { event: 'transcription_completed' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(h.calls).toEqual([]);
    });

    it('keeps the rows on screen when the refresh fails', async () => {
      let fail = false;
      const h = harness({ ...baseRoutes, 'GET /transcription/history?limit=50&days=7': () => { if (fail) throw new Error('offline'); return { success: true, transcriptions: [row('a')] }; } });
      await h.panel.handleReady('settings');
      fail = true;
      h.events.length = 0;
      h.panel.handleBackendEvent('transcription_completed', { event: 'transcription_completed' });
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(h.events.filter((event) => event.type === 'snapshot')).toEqual([]);
    });

    it('reads once more when events arrive during a read, and drops a read answered after the filter changed', async () => {
      let reads = 0;
      let releaseFirst: () => void = () => {};
      const h = harness({
        ...baseRoutes,
        'GET /transcription/history?limit=50&days=7': () => {
          reads += 1;
          if (reads === 2) return new Promise((resolve) => { releaseFirst = () => resolve({ success: true, transcriptions: [row('stale-week')] }); });
          return { success: true, transcriptions: [row('a')] };
        },
        'GET /transcription/history?limit=50&days=30': () => ({ success: true, transcriptions: [row('month')] }),
      });
      await h.panel.handleReady('settings');
      h.panel.handleBackendEvent('transcription_started', { event: 'transcription_started' });
      h.panel.handleBackendEvent('transcription_completed', { event: 'transcription_completed' });
      await h.panel.handleIntent('settings', 'basilTranscriptionHistoryBridge', { type: 'requestSetTimeFrame', requestId: 't', timeFrameId: 'month' });
      releaseFirst();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(ids(lastSnapshot(h.events))).toEqual(['month']);
      expect(reads).toBeGreaterThanOrEqual(2);
    });
  });

  it('plays through the helper, reports progress, and clears when playback ends', async () => {
    let playing = true;
    const h = harness({ ...baseRoutes, 'GET /transcription/audio/a': () => 'RIFF' }, (method) => {
      if (method === 'playback.status') return playing ? { playing: true, playbackId: 'a', positionSeconds: 0.5, durationSeconds: 2 } : { playing: false };
      return {};
    });
    await h.panel.handleReady('settings');
    await h.panel.handleIntent('settings', 'basilTranscriptionHistoryBridge', { type: 'requestPlayAudio', requestId: 'p', transcriptionId: 'a' });
    const start = h.helperCalls.find((call) => call.method === 'playback.start')!;
    expect(fs.readFileSync(String(start.params.path), 'utf8')).toBe('RIFF');
    expect(h.events).toContainEqual({ type: 'playbackProgress', transcriptionId: 'a', positionSeconds: 0.5, durationSeconds: 2 });
    expect(h.events.filter((event) => event.type === 'snapshot').pop()!.currentlyPlayingId).toBe('a');
    playing = false;
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(fs.existsSync(String(start.params.path))).toBe(false);
    expect(h.events.filter((event) => event.type === 'snapshot').pop()!.currentlyPlayingId).toBeNull();
    fs.rmSync(h.tempDirectory, { recursive: true, force: true });
  });

  it('reports a playback failure with the backend detail', async () => {
    const h = harness(baseRoutes);
    await h.panel.handleReady('settings');
    await h.panel.handleIntent('settings', 'basilTranscriptionHistoryBridge', { type: 'requestPlayAudio', requestId: 'p', transcriptionId: 'a' });
    expect(h.events.pop()).toEqual({ type: 'intentResult', requestId: 'p', status: 'error', message: 'Failed to play audio: Not Found' });
  });

  it('tracks retranscription progress only while one runs', async () => {
    let release: () => void = () => {};
    const h = harness({
      ...baseRoutes,
      'POST /transcription/a/retranscribe': (body) =>
        new Promise((resolve) => {
          // The backend's `RetranscribeRequest` reads `model_id`; a camelCase `modelId` would be dropped and the current model used.
          expect(body).toEqual({ model_id: 'whisper' });
          release = () => resolve({ success: true });
        }),
    });
    await h.panel.handleReady('settings');
    h.panel.handleBackendEvent('transcription_progress', { data: { stage_progress: 0.2 } });
    const pending = h.panel.handleIntent('settings', 'basilTranscriptionHistoryBridge', { type: 'requestRetranscribe', requestId: 'r', transcriptionId: 'a', modelId: 'whisper' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    h.panel.handleBackendEvent('transcription_progress', { event: 'transcription_progress', data: { message: 'Halfway', current_time_seconds: 1, audio_duration_seconds: 4 } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(h.events.filter((event) => event.type === 'snapshot').pop()).toMatchObject({ activeRetranscriptionId: 'a', retranscriptionProgressMessage: 'Halfway', retranscriptionProgressFraction: 0.25 });
    release();
    await pending;
    expect(h.events.filter((event) => event.type === 'snapshot').pop()).toMatchObject({ activeRetranscriptionId: null, retranscriptionProgressFraction: null });
    expect(h.events.pop()).toEqual({ type: 'intentResult', requestId: 'r', status: 'success' });
  });
});
