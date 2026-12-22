import type { BackendApiClient } from '../backend/backendApiClient';
import { loadTranscriptionModels } from '../transcription/transcriptionModels';
import type { MeetingSession } from './meetingSession';

type JsonRecord = Record<string, unknown>;

export const RECORD_ONLY_IDLE_STATUS_MESSAGE = 'Ready to record (live transcription off)';
const PREINITIALIZE_TIMEOUT_MS = 60_000;

export function liveTranscriptionControlMessage(enabled: boolean): string {
  return `{"type":"native_live_transcription","enabled":${enabled ? 'true' : 'false'}}`;
}

/** Words shown in place of "Ready" when the live engine did not load: names the reason and says recording still works. */
export function preinitializeFailureStatusMessage(reason: string): string {
  const trimmed = reason.trim();
  const sentence = trimmed.endsWith('.') ? trimmed : `${trimmed}.`;
  return `Live transcription is not ready: ${sentence} You can still press Start: Basil records the audio and tries to load the model again.`;
}

/** The reason a pre-initialize response describes a failed engine load, or null when the engine loaded. */
export function preinitializeFailureReason(status: string, json: JsonRecord): string | null {
  if (status !== 'failed') return null;
  const detail = typeof json.last_initialize_error === 'string' ? json.last_initialize_error.trim() : '';
  return detail === '' ? 'The live transcription engine could not be loaded.' : detail;
}

/** Words shown when live transcription cannot run: names the reason when the backend reported one and says the audio is still being recorded. */
export function liveTranscriptionUnavailableMessage(detail: string | null): string {
  const trimmed = detail?.trim() ?? '';
  if (trimmed === '') return 'Live transcription unavailable; recording continues';
  const reason = trimmed.endsWith('.') ? trimmed : `${trimmed}.`;
  return `Live transcription unavailable: ${reason} Recording continues, and the transcript can be created after you stop.`;
}

export interface MeetingStartupHooks {
  sendControlToActiveSockets(text: string): void;
  refreshAudioProcesses(): Promise<void>;
}

/** Port of `LiveTranscriptionViewModel.initialize`, the model loads, and the live-transcription controls in `+CaptureControl`. */
export class MeetingStartupController {
  constructor(
    private readonly session: MeetingSession,
    private readonly api: BackendApiClient,
    private readonly hooks: MeetingStartupHooks,
  ) {}

  recordingStatusMessage(): string {
    const vm = this.session.vm;
    if (vm.isCapturePaused) return 'Paused';
    return vm.sessionLiveTranscriptionEnabled ? 'Recording and transcribing...' : 'Recording (live transcription off)';
  }

  async initialize(): Promise<void> {
    const vm = this.session.vm;
    vm.transcriptionState = 'loadingModels';
    vm.statusMessage = 'Loading models...';
    // System audio is marked available before the first await, so a recording started while the models are still loading captures it too instead of recording the microphone alone.
    const audioProcesses = this.hooks.refreshAudioProcesses();
    await this.loadLiveTranscriptionDefault();
    if (this.session.isDisposed) return;
    if (vm.sessionLiveTranscriptionEnabled) {
      await this.preinitializeBackendModels();
    } else {
      vm.transcriptionState = 'idle';
      vm.statusMessage = RECORD_ONLY_IDLE_STATUS_MESSAGE;
    }
    await audioProcesses;
  }

  async preinitializeBackendModels(): Promise<void> {
    try {
      const response = await this.api.requestRaw('POST', '/whisper-live/initialize', {}, {}, PREINITIALIZE_TIMEOUT_MS);
      if (this.session.isDisposed) return;
      if (response.status === 200) {
        const json = response.data;
        const record = json && typeof json === 'object' && !Array.isArray(json) ? (json as JsonRecord) : null;
        if (record && typeof record.status === 'string') {
          const reason = preinitializeFailureReason(record.status, record);
          if (reason) console.warn(`[BasilDesktop] live transcription engine pre-initialization failed. Reason: ${reason}`);
          this.finishPreinitialize(reason ? preinitializeFailureStatusMessage(reason) : 'Ready to start transcription');
        } else {
          this.finishPreinitialize('Ready to start transcription');
        }
      } else {
        const reason = `The backend answered the model pre-load request with HTTP ${response.status}.`;
        console.warn(`[BasilDesktop] live transcription engine pre-initialization failed. Reason: ${reason}`);
        this.finishPreinitialize(preinitializeFailureStatusMessage(reason));
      }
    } catch (err) {
      if (this.session.isDisposed) return;
      const message = err instanceof Error ? err.message : String(err);
      const timedOut = err instanceof Error && err.name === 'AbortError';
      const reason = timedOut
        ? 'The live transcription model is still loading, which can take a few minutes the first time because it downloads.'
        : `The backend could not be reached to load the live transcription model: ${message}`;
      console.warn(`[BasilDesktop] live transcription engine pre-initialization did not complete (POST /whisper-live/initialize). Reason: ${reason}`);
      this.finishPreinitialize(preinitializeFailureStatusMessage(reason));
    }
  }

  /** Leaves the loading state once the pre-load request ends, without touching a recording's own message. */
  finishPreinitialize(message: string): void {
    const vm = this.session.vm;
    if (vm.transcriptionState === 'loadingModels' || !vm.isRecording) vm.transcriptionState = 'idle';
    if (vm.isRecording) return;
    vm.statusMessage = vm.sessionLiveTranscriptionEnabled ? message : RECORD_ONLY_IDLE_STATUS_MESSAGE;
  }

  /** Applies the saved "live transcription by default" setting unless the user already chose for this meeting. */
  async loadLiveTranscriptionDefault(): Promise<void> {
    let enabled: boolean;
    try {
      const raw = await this.api.getJson<{ settings?: { live_transcription_by_default?: unknown } }>('/settings/transcription');
      if (typeof raw?.settings?.live_transcription_by_default !== 'boolean') return;
      enabled = raw.settings.live_transcription_by_default;
    } catch {
      return;
    }
    const vm = this.session.vm;
    if (this.session.isDisposed || vm.liveTranscriptionSelectionTouched || vm.isRecording) return;
    const wasEnabled = vm.sessionLiveTranscriptionEnabled;
    vm.sessionLiveTranscriptionEnabled = enabled;
    if (enabled) {
      if (!wasEnabled && vm.transcriptionState !== 'loadingModels') void this.prepareLiveTranscriptionModels();
    } else if (vm.transcriptionState !== 'loadingModels') {
      vm.statusMessage = RECORD_ONLY_IDLE_STATUS_MESSAGE;
    }
  }

  async prepareLiveTranscriptionModels(): Promise<void> {
    const vm = this.session.vm;
    vm.transcriptionState = 'loadingModels';
    vm.statusMessage = 'Loading models...';
    await this.preinitializeBackendModels();
    if (this.session.isDisposed) return;
    if (vm.isRecording) vm.statusMessage = this.recordingStatusMessage();
    else if (!vm.sessionLiveTranscriptionEnabled) vm.statusMessage = RECORD_ONLY_IDLE_STATUS_MESSAGE;
  }

  /** Switches live transcription for the current or next recording part; while recording, audio keeps flowing with no gap. */
  setSessionLiveTranscriptionEnabled(enabled: boolean): void {
    const vm = this.session.vm;
    vm.liveTranscriptionSelectionTouched = true;
    if (enabled === vm.sessionLiveTranscriptionEnabled) return;
    vm.sessionLiveTranscriptionEnabled = enabled;
    if (vm.isRecording) {
      if (!enabled) vm.liveTranscriptionWasDisabledThisPart = true;
      this.hooks.sendControlToActiveSockets(liveTranscriptionControlMessage(enabled));
      vm.statusMessage = this.recordingStatusMessage();
      return;
    }
    if (enabled) {
      if (vm.transcriptionState !== 'loadingModels') void this.prepareLiveTranscriptionModels();
    } else {
      if (vm.transcriptionState === 'loadingModels') vm.transcriptionState = 'idle';
      vm.statusMessage = RECORD_ONLY_IDLE_STATUS_MESSAGE;
    }
  }

  /** Chooses the live engine for the next recording only; ignored while recording because the sockets already opened with their engine. */
  setSessionLiveEngineOverride(engine: string | null, choices: string[]): void {
    const vm = this.session.vm;
    if (vm.isRecording) return;
    if (engine !== null && !choices.includes(engine)) return;
    vm.sessionLiveEngineOverride = engine;
  }

  /** The backend could not start live transcription mid-recording; keep recording and transcribe after the meeting ends. */
  handleLiveTranscriptionUnavailable(detail: string | null): void {
    const vm = this.session.vm;
    if (!vm.isRecording || !vm.sessionLiveTranscriptionEnabled) return;
    vm.sessionLiveTranscriptionEnabled = false;
    vm.liveTranscriptionWasDisabledThisPart = true;
    this.hooks.sendControlToActiveSockets(liveTranscriptionControlMessage(false));
    console.warn(`[BasilDesktop] live transcription unavailable; recording continues. Reason: ${detail ?? 'none reported'}`);
    vm.statusMessage = liveTranscriptionUnavailableMessage(detail);
  }

  async loadAvailableModels(): Promise<void> {
    const vm = this.session.vm;
    vm.isLoadingModels = true;
    const result = await loadTranscriptionModels(this.api);
    if (this.session.isDisposed) return;
    const options = result.options;
    vm.availableModels = options.map((option) => option.displayName);
    vm.transcriptionModelOptions = options.map((option) => ({ id: option.id, displayName: option.displayName, provider: option.provider, isApiModel: option.isApiModel }));
    vm.isLoadingModels = false;
    vm.selectedModel = result.currentModelId;
    const selected = options.find((option) => option.id === result.currentModelId || option.displayName === result.currentModelId);
    if (selected) vm.postProcessingModel = selected.displayName;
    else if (options.length > 0) vm.postProcessingModel = options[0].displayName;
  }
}
