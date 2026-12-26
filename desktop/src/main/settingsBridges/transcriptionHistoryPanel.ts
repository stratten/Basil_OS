import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadTranscriptionModels, type TranscriptionModelOption } from '../transcription/transcriptionModels';
import { asArray, asRecord, errorMessage, logMalformed, optionalNum, optionalStr, requestIdOf, str, type JsonRecord, type SettingsPanelDeps, type SettingsPanelModule } from './settingsPanelKit';

const BRIDGE = 'basilTranscriptionHistoryBridge';
const LIST_LIMIT = 50;
const SEARCH_DEBOUNCE_MS = 300;
const SNAPSHOT_DEBOUNCE_MS = 150;
const PLAYBACK_PROGRESS_MS = 250;
const RETRANSCRIBE_TIMEOUT_MS = 600_000;
/** Backend broadcasts after which the history has a new row, or a changed one, that the page has not been told about. */
const HISTORY_CHANGING_EVENTS: ReadonlySet<string> = new Set(['transcription_started', 'transcription_completed', 'transcription_failed']);

export const TIME_FRAMES = [
  { id: 'day', label: '24 Hours', days: 1 },
  { id: 'week', label: '7 Days', days: 7 },
  { id: 'month', label: '30 Days', days: 30 },
  { id: 'all', label: 'All Time', days: null },
] as const;
export type TimeFrameId = (typeof TIME_FRAMES)[number]['id'];

export interface TranscriptionRecord {
  id: string;
  timestamp: string;
  transcriptionText: string;
  modelName: string;
  durationSeconds: number | null;
  lastTranscribedAt: string | null;
  wasEdited: boolean;
  editedText: string | null;
  status: string | null;
  errorMessage: string | null;
}

/** Decodes one row the way the Swift `TranscriptionRecord` does; a row missing a required field fails the whole list, as `JSONDecoder` would. */
export function parseTranscriptionRecord(raw: unknown): TranscriptionRecord | null {
  const r = asRecord(raw);
  if (typeof r.id !== 'string' || typeof r.timestamp !== 'string' || typeof r.transcription_text !== 'string' || typeof r.model_name !== 'string' || typeof r.audio_file_path !== 'string' || typeof r.language !== 'string' || typeof r.was_edited !== 'boolean') return null;
  return {
    id: r.id,
    timestamp: r.timestamp,
    transcriptionText: r.transcription_text,
    modelName: r.model_name,
    durationSeconds: optionalNum(r.duration_seconds),
    lastTranscribedAt: optionalStr(r.last_transcribed_at),
    wasEdited: r.was_edited,
    editedText: optionalStr(r.edited_text),
    status: optionalStr(r.status),
    errorMessage: optionalStr(r.error_message),
  };
}

export function formattedDuration(seconds: number | null): string {
  if (seconds === null) return 'Unknown';
  const whole = Math.trunc(seconds);
  return `${Math.trunc(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** `TranscriptionStatus.fromRaw`: rows from older backends without a status read as completed. */
export function statusKind(raw: string | null): 'pending' | 'completed' | 'failed' {
  return raw === 'pending' || raw === 'failed' ? raw : 'completed';
}

export function recordPayload(record: TranscriptionRecord): JsonRecord {
  const last = record.lastTranscribedAt;
  return {
    id: record.id,
    recordedAt: record.timestamp,
    lastTranscribedAt: last && last !== record.timestamp ? last : null,
    formattedDuration: formattedDuration(record.durationSeconds),
    displayText: record.wasEdited && record.editedText !== null ? record.editedText : record.transcriptionText,
    modelName: record.modelName,
    status: statusKind(record.status),
    errorMessage: record.errorMessage,
  };
}

export function historyQueryPath(searchText: string, days: number | null): string {
  const params = new URLSearchParams();
  if (searchText) params.set('query', searchText);
  else params.set('limit', String(LIST_LIMIT));
  if (days !== null) params.set('days', String(days));
  if (searchText) params.set('limit', String(LIST_LIMIT));
  return `${searchText ? '/transcription/search' : '/transcription/history'}?${params.toString()}`;
}

export interface TranscriptionHistoryPanelDeps extends SettingsPanelDeps {
  forwardToNativeHelper: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  tempDirectory?: string;
}

/** Port of `TranscriptionHistoryViewModel` and `SettingsShellWindowController+TranscriptionHistory`. */
export class TranscriptionHistoryPanel implements SettingsPanelModule {
  readonly bridges: ReadonlySet<string> = new Set([BRIDGE]);
  private windowId: string | null = null;
  private transcriptions: TranscriptionRecord[] = [];
  private isLoading = false;
  private error: string | null = null;
  private timeFrame: TimeFrameId = 'week';
  private searchText = '';
  private currentlyPlayingId: string | null = null;
  private activeRetranscriptionId: string | null = null;
  private progressMessage: string | null = null;
  private progressFraction: number | null = null;
  private models: TranscriptionModelOption[] = [];
  private currentModelId = '';
  private modelsLoaded: Promise<void> | null = null;
  private loadGeneration = 0;
  private searchTimer: NodeJS.Timeout | null = null;
  private snapshotTimer: NodeJS.Timeout | null = null;
  private progressTimer: NodeJS.Timeout | null = null;
  private playbackFile: string | null = null;
  private playbackCounter = 0;
  private backgroundRefreshRunning = false;
  private backgroundRefreshQueued = false;

  constructor(private readonly deps: TranscriptionHistoryPanelDeps) {}

  private days(): number | null {
    return TIME_FRAMES.find((frame) => frame.id === this.timeFrame)?.days ?? null;
  }

  private stateEvent(type: 'init' | 'snapshot'): JsonRecord {
    return {
      type,
      isLoading: this.isLoading,
      error: this.error,
      timeFrameId: this.timeFrame,
      searchText: this.searchText,
      currentlyPlayingId: this.currentlyPlayingId,
      activeRetranscriptionId: this.activeRetranscriptionId,
      retranscriptionProgressMessage: this.progressMessage,
      retranscriptionProgressFraction: this.progressFraction,
      currentGlobalTranscriptionModelId: this.currentModelId,
      availableRetranscriptionModels: this.models.map((model) => ({ id: model.id, displayName: model.displayName, isApiModel: model.isApiModel, provider: model.provider })),
      transcriptions: this.transcriptions.map(recordPayload),
    };
  }

  private send(event: JsonRecord): void {
    if (this.windowId) this.deps.emit(this.windowId, BRIDGE, event);
  }

  private sendSnapshot(): void {
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
    this.send(this.stateEvent('snapshot'));
  }

  /** The `objectWillChange` debounce: any change the page did not ask for reaches it within 150 ms. */
  private scheduleSnapshot(): void {
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = setTimeout(() => this.sendSnapshot(), SNAPSHOT_DEBOUNCE_MS);
  }

  private ensureModelsLoaded(): Promise<void> {
    this.modelsLoaded ??= loadTranscriptionModels(this.deps.api).then((list) => {
      this.models = list.options;
      this.currentModelId = list.currentModelId;
    });
    return this.modelsLoaded;
  }

  async loadTranscriptions(): Promise<void> {
    this.isLoading = true;
    this.error = null;
    this.scheduleSnapshot();
    const searching = this.searchText !== '';
    try {
      const response = asRecord(await this.deps.api.getJson<unknown>(historyQueryPath(this.searchText, this.days())));
      const rows = asArray(response.transcriptions).map(parseTranscriptionRecord);
      if (typeof response.success !== 'boolean' || !Array.isArray(response.transcriptions) || rows.some((row) => row === null)) {
        throw new Error('Basil returned a response that could not be read.');
      }
      if (response.success) this.transcriptions = rows as TranscriptionRecord[];
      else this.error = str(response.error) || 'Unknown error occurred';
    } catch (error) {
      const detail = errorMessage(error, 'The request failed.');
      this.error = searching ? `Search failed: ${detail}` : `Failed to load transcriptions: ${detail}`;
    }
    this.isLoading = false;
    this.scheduleSnapshot();
  }

  /**
   * Re-reads the list for the current filter and search after a transcription starts, finishes, or fails, so the open page shows it without a filter change or a reopen. It is quiet: no loading state, and a failed read keeps the rows already shown. A read that was answered after the filter or search changed is dropped, and events that arrive during a read cause one more read afterward.
   */
  private async refreshInBackground(): Promise<void> {
    if (this.windowId === null) return;
    if (this.backgroundRefreshRunning) {
      this.backgroundRefreshQueued = true;
      return;
    }
    this.backgroundRefreshRunning = true;
    try {
      do {
        this.backgroundRefreshQueued = false;
        const requestedPath = historyQueryPath(this.searchText, this.days());
        try {
          const response = asRecord(await this.deps.api.getJson<unknown>(requestedPath));
          const rows = asArray(response.transcriptions).map(parseTranscriptionRecord);
          const readable = response.success === true && Array.isArray(response.transcriptions) && !rows.some((candidate) => candidate === null);
          if (readable && this.windowId !== null && requestedPath === historyQueryPath(this.searchText, this.days())) {
            this.transcriptions = rows as TranscriptionRecord[];
            this.scheduleSnapshot();
          }
        } catch {
          // The rows already shown stay; the next load or event reports a persistent backend problem.
        }
      } while (this.backgroundRefreshQueued);
    } finally {
      this.backgroundRefreshRunning = false;
    }
  }

  /** The Settings window closed: nothing is listening, so new transcriptions need no refresh until the page asks again. */
  handleSettingsClosed(): void {
    this.windowId = null;
  }

  async handleReady(windowId: string): Promise<void> {
    this.windowId = windowId;
    this.loadGeneration += 1;
    const generation = this.loadGeneration;
    await Promise.all([this.ensureModelsLoaded(), this.loadTranscriptions()]);
    if (generation !== this.loadGeneration) return;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
    this.send({ ...this.stateEvent('init'), protocolVersion: 1, timeFrameOptions: TIME_FRAMES.map(({ id, label }) => ({ id, label })) });
  }

  async handleIntent(windowId: string, _handlerName: string, body: JsonRecord): Promise<void> {
    this.windowId = windowId;
    const type = str(body.type);
    if (type === 'requestSeekAudio') {
      const seconds = body.seconds;
      if (typeof body.transcriptionId !== 'string' || !body.transcriptionId || typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
        logMalformed('TRANSCRIPTION_HISTORY', type);
        return;
      }
      if (this.currentlyPlayingId === body.transcriptionId) await this.seekAudio(seconds);
      return;
    }
    const requestId = requestIdOf(body);
    if (!requestId) {
      logMalformed('TRANSCRIPTION_HISTORY', type || 'unknown');
      return;
    }
    switch (type) {
      case 'requestSetTimeFrame': {
        const frame = TIME_FRAMES.find((candidate) => candidate.id === body.timeFrameId);
        if (typeof body.timeFrameId !== 'string') return logMalformed('TRANSCRIPTION_HISTORY', type);
        if (!frame) {
          this.send({ type: 'intentResult', requestId, status: 'error', message: 'Unrecognized time frame.' });
          return;
        }
        this.timeFrame = frame.id;
        await this.loadTranscriptions();
        this.sendSnapshot();
        this.send({ type: 'intentResult', requestId, status: 'success' });
        return;
      }
      case 'requestSetSearchText':
        if (typeof body.text !== 'string') return logMalformed('TRANSCRIPTION_HISTORY', type);
        this.searchText = body.text;
        this.performSearch();
        this.send({ type: 'intentResult', requestId, status: 'success' });
        return;
      case 'requestPlayAudio':
        await this.rowAction(requestId, body.transcriptionId, type, (record) => this.playAudio(record));
        return;
      case 'requestStopAudio':
        await this.stopAudio();
        this.sendSnapshot();
        this.send({ type: 'intentResult', requestId, status: 'success' });
        return;
      case 'requestRetranscribe':
        await this.rowAction(requestId, body.transcriptionId, type, (record) => this.retranscribe(record, typeof body.modelId === 'string' ? body.modelId : null));
        return;
      case 'requestDeleteTranscription':
        await this.rowAction(requestId, body.transcriptionId, type, (record) => this.deleteTranscription(record));
        return;
      default:
        logMalformed('TRANSCRIPTION_HISTORY', type);
    }
  }

  private async rowAction(requestId: string, transcriptionId: unknown, type: string, apply: (record: TranscriptionRecord) => Promise<boolean>): Promise<void> {
    if (typeof transcriptionId !== 'string') return logMalformed('TRANSCRIPTION_HISTORY', type);
    const record = this.transcriptions.find((candidate) => candidate.id === transcriptionId);
    if (!record) {
      this.send({ type: 'intentResult', requestId, status: 'error', message: 'This transcription is no longer available.' });
      return;
    }
    const succeeded = await apply(record);
    this.sendSnapshot();
    this.send(succeeded ? { type: 'intentResult', requestId, status: 'success' } : { type: 'intentResult', requestId, status: 'error', message: this.error ?? 'The action failed.' });
  }

  private performSearch(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      void this.loadTranscriptions();
    }, SEARCH_DEBOUNCE_MS);
  }

  async playAudio(record: TranscriptionRecord): Promise<boolean> {
    await this.stopAudio();
    this.error = null;
    this.currentlyPlayingId = record.id;
    this.playbackCounter += 1;
    const file = path.join(this.deps.tempDirectory ?? os.tmpdir(), `basil-transcription-playback-${process.pid}-${this.playbackCounter}.wav`);
    try {
      const audio = await this.deps.api.getBytes(`/transcription/audio/${encodeURIComponent(record.id)}`);
      await fs.writeFile(file, audio);
      this.playbackFile = file;
      await this.deps.forwardToNativeHelper('playback.start', { playbackId: record.id, path: file });
    } catch (error) {
      await this.removePlaybackFile();
      this.currentlyPlayingId = null;
      this.error = `Failed to play audio: ${errorMessage(error, 'The audio could not be played.')}`;
      return false;
    }
    await this.publishProgress();
    this.progressTimer = setInterval(() => void this.publishProgress(), PLAYBACK_PROGRESS_MS);
    return true;
  }

  private progressFrom(raw: unknown): boolean {
    const status = asRecord(raw);
    const playingId = this.currentlyPlayingId;
    if (!playingId || status.playing !== true || status.playbackId !== playingId) return false;
    const duration = optionalNum(status.durationSeconds);
    const position = optionalNum(status.positionSeconds);
    if (duration !== null && duration > 0 && position !== null) {
      this.send({ type: 'playbackProgress', transcriptionId: playingId, positionSeconds: Math.min(Math.max(position, 0), duration), durationSeconds: duration });
    }
    return true;
  }

  /** The 4 Hz position tick; the player stopping on its own is `audioPlayerDidFinishPlaying`. */
  private async publishProgress(): Promise<void> {
    if (!this.currentlyPlayingId) return;
    let status: unknown = null;
    try {
      status = await this.deps.forwardToNativeHelper('playback.status', {});
    } catch {
      status = null;
    }
    if (!this.progressFrom(status) && this.currentlyPlayingId) {
      this.stopProgressTimer();
      this.currentlyPlayingId = null;
      await this.removePlaybackFile();
      this.scheduleSnapshot();
    }
  }

  private async seekAudio(seconds: number): Promise<void> {
    try {
      this.progressFrom(await this.deps.forwardToNativeHelper('playback.seek', { seconds }));
    } catch {
      // A seek the helper cannot apply leaves the playhead where it is.
    }
  }

  private stopProgressTimer(): void {
    if (this.progressTimer) clearInterval(this.progressTimer);
    this.progressTimer = null;
  }

  private async removePlaybackFile(): Promise<void> {
    const file = this.playbackFile;
    this.playbackFile = null;
    if (file) await fs.rm(file, { force: true }).catch(() => {});
  }

  async stopAudio(): Promise<void> {
    this.stopProgressTimer();
    const wasPlaying = this.currentlyPlayingId !== null || this.playbackFile !== null;
    this.currentlyPlayingId = null;
    if (wasPlaying) await this.deps.forwardToNativeHelper('playback.stop', {}).catch(() => {});
    await this.removePlaybackFile();
  }

  async deleteTranscription(record: TranscriptionRecord): Promise<boolean> {
    this.error = null;
    try {
      const response = asRecord(await this.deps.api.deleteJson<unknown>(`/transcription/${encodeURIComponent(record.id)}`));
      // `DELETE /transcription/{id}` answers HTTP 200 with `{success, message, error}` even when nothing was deleted.
      if (response.success === true) {
        this.transcriptions = this.transcriptions.filter((candidate) => candidate.id !== record.id);
        return true;
      }
      this.error = typeof response.error === 'string' && response.error ? response.error : 'Basil could not delete this transcription.';
      return false;
    } catch (error) {
      this.error = `Failed to delete transcription: ${errorMessage(error, 'The request failed.')}`;
      return false;
    }
  }

  async retranscribe(record: TranscriptionRecord, modelId: string | null): Promise<boolean> {
    this.error = null;
    this.activeRetranscriptionId = record.id;
    this.progressMessage = 'Preparing retranscription...';
    this.progressFraction = null;
    this.scheduleSnapshot();
    let succeeded = false;
    try {
      const response = asRecord(await this.deps.api.postJson<unknown>(`/transcription/${encodeURIComponent(record.id)}/retranscribe`, modelId === null ? {} : { model_id: modelId }, RETRANSCRIBE_TIMEOUT_MS));
      if (typeof response.success !== 'boolean') throw new Error('Basil returned a response that could not be read.');
      await this.loadTranscriptions();
      succeeded = response.success;
      if (!succeeded && typeof response.error === 'string') this.error = response.error;
    } catch (error) {
      const message = `Failed to retranscribe: ${errorMessage(error, 'The request failed.')}`;
      await this.loadTranscriptions();
      this.error = message;
    }
    this.activeRetranscriptionId = null;
    this.progressMessage = null;
    this.progressFraction = null;
    return succeeded;
  }

  /** `setupWebSocketProgressSubscription`: progress only matters while a retranscription runs. */
  handleBackendEvent(eventType: string, json: JsonRecord): void {
    if (HISTORY_CHANGING_EVENTS.has(eventType)) {
      void this.refreshInBackground();
      return;
    }
    if (eventType !== 'transcription_progress' || this.activeRetranscriptionId === null) return;
    const payload = json.data && typeof json.data === 'object' ? asRecord(json.data) : json;
    if (typeof payload.message === 'string' && payload.message) this.progressMessage = payload.message;
    const stage = optionalNum(payload.stage_progress);
    const current = optionalNum(payload.current_time_seconds);
    const duration = optionalNum(payload.audio_duration_seconds);
    if (stage !== null) this.progressFraction = Math.min(Math.max(stage, 0), 1);
    else if (current !== null && duration !== null && duration > 0) this.progressFraction = Math.min(Math.max(current / duration, 0), 1);
    this.scheduleSnapshot();
  }
}
