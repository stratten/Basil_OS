import { randomUUID } from 'node:crypto';
import { acknowledgedBytes, OutboundAudioRetention, type RetainedChunk } from './meetingAudioRetention';
import { LiveAudioSocket } from './meetingLiveSocket';
import { nativeStreamTimingMessage, RECONNECT_MAX_ATTEMPTS, reconnectDelaySeconds, streamClockMarkerMessage, type MeetingRecordingClock } from './meetingRecordingClock';
import type { MeetingSession } from './meetingSession';
import type { AudioSource } from './meetingTranscript';

const STALL_CHECK_INTERVAL_MS = 5_000;

export interface LiveTranscriptionSettings {
  language: string;
  selectedModel: string;
}

export interface CaptureSocketHooks {
  getPort(): number;
  getHostToken(): string | null;
  settings(): LiveTranscriptionSettings | null;
  recordingStatusMessage(): string;
  /** A text frame that is not an acknowledgment. */
  message(source: AudioSource, text: string): void;
  /** The socket failed after it connected. */
  socketFailed(source: AudioSource, message: string): void;
  stopRecording(): void;
  isMicrophoneInputRecoveryRunning(): boolean;
  systemAudioSourceName(): string | null;
}

interface SourceState {
  socket: LiveAudioSocket | null;
  timingReady: boolean;
  reconnectInFlight: boolean;
  reconnectAttempt: number;
  readonly retention: OutboundAudioRetention;
}

const newSource = (): SourceState => ({ socket: null, timingReady: false, reconnectInFlight: false, reconnectAttempt: 0, retention: new OutboundAudioRetention() });

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

class Canceled extends Error {}

/** Port of `+WebSocket`, `+SystemAudioWebSocket`, `+AudioRetention`, and `SystemAudioChunkSender`'s send gate: one socket per source, replayed retention, and per-source recovery with backoff. */
export class MeetingCaptureSockets {
  private readonly sources: Record<AudioSource, SourceState> = { Microphone: newSource(), SystemAudio: newSource() };
  private stallWatchdog: ReturnType<typeof setInterval> | null = null;
  /** `microphoneRecoveryGeneration`: a newer recovery or a stop invalidates older ones. */
  private microphoneGeneration = 0;
  private systemGeneration = 0;
  private microphoneRecovery: Promise<void> | null = null;

  constructor(
    private readonly session: MeetingSession,
    private readonly clock: MeetingRecordingClock,
    private readonly hooks: CaptureSocketHooks,
  ) {}

  socket(source: AudioSource): LiveAudioSocket | null {
    return this.sources[source].socket;
  }

  get microphoneReconnectInFlight(): boolean {
    return this.sources.Microphone.reconnectInFlight;
  }

  /** `microphoneReconnectInFlight` is also held by the device-change recovery, which owns the reconnect while it runs. */
  set microphoneReconnectInFlight(value: boolean) {
    this.sources.Microphone.reconnectInFlight = value;
  }

  get pendingMicrophoneRecovery(): Promise<void> | null {
    return this.microphoneRecovery;
  }

  /** `prepareFreshRecordingSession` and `prepareResumeRecordingSession`'s timing reset. */
  resetStreamTiming(): void {
    this.sources.Microphone.timingReady = false;
    this.sources.SystemAudio.timingReady = false;
  }

  /** `recordingStateDidChangeForAudioRetention`: forgets retained audio and runs the stall watchdog for the life of the recording. */
  recordingStateChanged(isRecording: boolean): void {
    this.sources.Microphone.retention.reset();
    this.sources.SystemAudio.retention.reset();
    if (this.stallWatchdog) clearInterval(this.stallWatchdog);
    this.stallWatchdog = null;
    if (isRecording) this.stallWatchdog = setInterval(() => this.recoverSocketsThatStoppedConfirmingAudio(), STALL_CHECK_INTERVAL_MS);
  }

  restartStallClocks(): void {
    this.sources.Microphone.retention.restartStallClock();
    this.sources.SystemAudio.retention.restartStallClock();
  }

  /** Retains a captured chunk and sends it when its socket is live. */
  submit(source: AudioSource, data: Buffer, startElapsed: number): void {
    const state = this.sources[source];
    const vm = this.session.vm;
    if (source === 'SystemAudio' && (!vm.isRecording || vm.isCapturePaused)) return;
    const canSend =
      source === 'Microphone'
        ? () => state.timingReady && state.socket !== null
        : () => vm.isRecording && !state.reconnectInFlight && !vm.isCapturePaused && state.timingReady && state.socket !== null;
    state.retention.submit(data, startElapsed, canSend, (chunk) => {
      if (state.socket) this.sendChunk(source, chunk, state.socket);
    });
    if (source === 'SystemAudio' && !state.reconnectInFlight && state.timingReady && state.socket === null && vm.isRecording) {
      if (vm.connectionState === 'recording' || vm.connectionState === 'connecting') this.recoverSystemAudio('socket not connected');
    }
  }

  private sendChunk(source: AudioSource, chunk: RetainedChunk, socket: LiveAudioSocket): void {
    if (this.clock.claimMarker(source, chunk.startElapsed)) socket.sendText(streamClockMarkerMessage(chunk.startElapsed));
    if (socket.sendBinary(chunk.data)) return;
    const reason = 'send failed: Socket is not connected';
    queueMicrotask(() => (source === 'Microphone' ? this.recoverMicrophone(reason) : this.recoverSystemAudio(reason)));
  }

  sendControlToActiveSockets(text: string): void {
    for (const state of [this.sources.Microphone, this.sources.SystemAudio]) state.socket?.sendText(text);
  }

  private socketUrl(source: AudioSource, sourceName: string): string {
    const settings = this.hooks.settings();
    if (!settings) throw new Error('Invalid transcription settings');
    const vm = this.session.vm;
    const params = new URLSearchParams();
    params.append('model', settings.selectedModel);
    params.append('language', settings.language);
    params.append('client', 'native');
    params.append('live_transcription', vm.sessionLiveTranscriptionEnabled ? 'true' : 'false');
    if (vm.sessionLiveEngineOverride !== null) params.append('live_engine', vm.sessionLiveEngineOverride);
    params.append('audio_ack', 'true');
    if (vm.meetingName !== '') {
      params.append('meeting_id', (source === 'Microphone' ? vm.microphoneMeetingId : vm.systemAudioMeetingId) ?? '');
      params.append('meeting_name', `${vm.meetingName} - ${sourceName}`);
      if (vm.meetingPurpose !== '') params.append('meeting_purpose', vm.meetingPurpose);
      if (vm.meetingParticipants !== '') params.append('meeting_participants', vm.meetingParticipants);
      params.append('audio_source', sourceName);
      if (vm.sessionId !== null) params.append('session_id', vm.sessionId);
      params.append('recording_mode', vm.recordingMode === 'resume' ? 'resume' : 'fresh');
      params.append('timeline_offset_seconds', String(vm.resumeTimelineOffsetSeconds));
      params.append('recording_part_index', String(vm.recordingPartIndex));
      if (vm.resumedFromMeetingId !== null) params.append('resumed_from_meeting_id', vm.resumedFromMeetingId);
      if (this.sources[source].reconnectInFlight) params.append('reconnect', 'true');
    }
    return `ws://localhost:${this.hooks.getPort()}/whisper-live/asr?${params.toString()}`;
  }

  /** `startListening` for the microphone or `startSystemAudioWebSocketConnection(sourceName:)`. */
  private async open(source: AudioSource, sourceName: string): Promise<void> {
    const vm = this.session.vm;
    if (source === 'Microphone' && vm.microphoneMeetingId === null) vm.microphoneMeetingId = randomUUID();
    if (source === 'SystemAudio' && vm.systemAudioMeetingId === null) vm.systemAudioMeetingId = randomUUID();
    if (vm.sessionId === null) vm.sessionId = randomUUID();
    const url = this.socketUrl(source, sourceName);
    const token = this.hooks.getHostToken();
    const state = this.sources[source];
    state.timingReady = false;
    const socket = new LiveAudioSocket(url, token ? ['basil.v1', `basil.token.${token}`] : ['basil.v1'], {
      message: (text) => {
        const bytes = acknowledgedBytes(text);
        if (bytes !== null) {
          if (state.socket === socket) state.retention.acknowledge(bytes);
          return;
        }
        this.hooks.message(source, text);
      },
      failed: (message) => {
        if (state.socket === socket) this.hooks.socketFailed(source, message);
      },
    });
    state.socket = socket;
    await socket.connect(source === 'Microphone' ? 'WebSocket connection timeout' : 'System audio WebSocket connection timeout');
  }

  /** `sendNativeStreamTimingControl(for:replayingRetainedAudio:)`. */
  sendTiming(source: AudioSource, replayingRetainedAudio: boolean): void {
    const state = this.sources[source];
    state.timingReady = false;
    const socket = state.socket;
    if (!socket) throw new Error('Invalid response from server');
    if (!replayingRetainedAudio) {
      if (!socket.sendText(nativeStreamTimingMessage(this.clock.elapsedSeconds()))) throw new Error('Socket is not connected');
      this.clock.resetMarker(source);
      state.timingReady = true;
      return;
    }
    let timingSent = true;
    const result = state.retention.replay(
      Math.max(0, this.clock.elapsedSeconds()),
      (offset) => {
        timingSent = socket.sendText(nativeStreamTimingMessage(offset));
        this.clock.resetMarker(source);
      },
      (chunk) => this.sendChunk(source, chunk, socket),
      () => {
        state.timingReady = true;
        if (source === 'SystemAudio') state.reconnectInFlight = false;
      },
    );
    if (!timingSent) {
      state.timingReady = false;
      throw new Error('Socket is not connected');
    }
    if (result.replayedChunks > 0 || result.droppedUnconfirmedAudio || result.discardedBytes > 0) {
      console.warn(
        `[BasilDesktop] Replayed ${(result.replayedBytes / 32_000).toFixed(1)} s of unconfirmed ${source === 'Microphone' ? 'microphone' : 'system'} audio after reconnecting; ${(result.discardedBytes / 32_000).toFixed(1)} s exceeded the retention limit; dropped unconfirmed audio: ${result.droppedUnconfirmedAudio}`,
      );
    }
  }

  async connectMicrophone(): Promise<void> {
    await this.open('Microphone', 'Microphone');
    this.sendTiming('Microphone', true);
  }

  async connectSystemAudio(sourceName: string): Promise<void> {
    await this.open('SystemAudio', sourceName);
    this.sendTiming('SystemAudio', true);
  }

  /** `stopRecording`'s socket teardown: asks each backend stream to finish, then closes it. */
  terminateAll(): void {
    for (const state of [this.sources.Microphone, this.sources.SystemAudio]) {
      state.socket?.terminate();
      state.socket = null;
    }
    this.microphoneGeneration += 1;
    this.systemGeneration += 1;
    this.microphoneRecovery = null;
    this.sources.Microphone.reconnectInFlight = false;
    this.sources.SystemAudio.reconnectInFlight = false;
    this.sources.Microphone.reconnectAttempt = 0;
    this.sources.SystemAudio.reconnectAttempt = 0;
    this.resetStreamTiming();
  }

  cancelSocket(source: AudioSource): void {
    this.sources[source].socket?.cancel();
    this.sources[source].socket = null;
  }

  /** Invalidates an in-flight socket recovery so a device-change recovery can take over. */
  supersedeMicrophoneRecovery(): number {
    this.microphoneGeneration += 1;
    return this.microphoneGeneration;
  }

  isCurrentMicrophoneGeneration(generation: number): boolean {
    return this.microphoneGeneration === generation;
  }

  /** `reconnectWebSocket`: backoff, a new microphone socket, and the replay. Throws when the attempt failed or was superseded. */
  async reconnectMicrophone(generation: number): Promise<void> {
    const vm = this.session.vm;
    this.cancelSocket('Microphone');
    vm.connectionState = 'connecting';
    vm.statusMessage = 'Connection lost, reconnecting...';
    await sleep(reconnectDelaySeconds(this.sources.Microphone.reconnectAttempt) * 1000);
    if (!this.isCurrentMicrophoneGeneration(generation) || !vm.isRecording) throw new Canceled();
    await this.open('Microphone', 'Microphone');
    if (!this.isCurrentMicrophoneGeneration(generation) || !vm.isRecording) throw new Canceled();
    this.sendTiming('Microphone', true);
    vm.connectionState = 'recording';
    vm.statusMessage = this.hooks.recordingStatusMessage();
    this.sources.Microphone.reconnectAttempt = 0;
  }

  /** `recoverMicrophoneWebSocket`: tears down a dead microphone socket and reconnects once, debounced, leaving system audio alone. */
  recoverMicrophone(reason: string): void {
    const vm = this.session.vm;
    const state = this.sources.Microphone;
    if (!vm.isRecording || state.reconnectInFlight || this.hooks.isMicrophoneInputRecoveryRunning()) return;
    state.reconnectAttempt += 1;
    if (state.reconnectAttempt >= RECONNECT_MAX_ATTEMPTS) {
      console.error(`[BasilDesktop] Microphone reconnect exhausted after ${state.reconnectAttempt} attempts (${reason}); giving up`);
      vm.statusMessage = 'Microphone audio capture stopped and could not reconnect. Recording may be incomplete.';
      vm.enableMicrophone = false;
      if (!vm.isSystemAudioAvailable || this.sources.SystemAudio.socket === null) {
        vm.connectionState = 'error';
        this.hooks.stopRecording();
      }
      return;
    }
    const generation = this.supersedeMicrophoneRecovery();
    state.reconnectInFlight = true;
    console.warn(`[BasilDesktop] Recovering microphone WebSocket (${reason}), attempt ${state.reconnectAttempt}`);
    const recovery = (async () => {
      try {
        await this.reconnectMicrophone(generation);
      } catch (err) {
        if (err instanceof Canceled || !this.isCurrentMicrophoneGeneration(generation)) return;
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[BasilDesktop] Microphone reconnect failed: ${message}`);
        if (this.isCurrentMicrophoneGeneration(generation)) {
          this.microphoneRecovery = null;
          state.reconnectInFlight = false;
        }
        setTimeout(() => this.recoverMicrophone(`reconnect attempt failed: ${message}`), 0);
      } finally {
        if (this.isCurrentMicrophoneGeneration(generation)) {
          this.microphoneRecovery = null;
          state.reconnectInFlight = false;
        }
      }
    })();
    this.microphoneRecovery = recovery;
  }

  /** `recoverSystemAudioWebSocket`: replaces a dead system-audio socket with backoff. */
  recoverSystemAudio(reason: string): void {
    const vm = this.session.vm;
    const state = this.sources.SystemAudio;
    if (!vm.isRecording || state.reconnectInFlight) return;
    state.reconnectAttempt += 1;
    if (state.reconnectAttempt >= RECONNECT_MAX_ATTEMPTS) {
      console.error(`[BasilDesktop] System audio reconnect exhausted after ${state.reconnectAttempt} attempts (${reason}); giving up`);
      vm.statusMessage = 'System audio capture stopped and could not reconnect. Recording may be incomplete.';
      if (this.sources.Microphone.socket === null) {
        vm.connectionState = 'error';
        this.hooks.stopRecording();
      }
      return;
    }
    state.reconnectInFlight = true;
    console.warn(`[BasilDesktop] Recovering system audio WebSocket (${reason}), attempt ${state.reconnectAttempt}`);
    this.cancelSocket('SystemAudio');
    const generation = ++this.systemGeneration;
    void (async () => {
      try {
        if (!vm.isRecording) return;
        await sleep(reconnectDelaySeconds(state.reconnectAttempt) * 1000);
        if (generation !== this.systemGeneration || !vm.isRecording) return;
        const sourceName = vm.systemAudioCaptureMode === 'globalOutput' ? 'System Audio' : this.hooks.systemAudioSourceName();
        if (sourceName === null) throw new Error('Audio engine setup failed');
        await this.open('SystemAudio', sourceName);
        if (generation !== this.systemGeneration || !vm.isRecording) return;
        this.sendTiming('SystemAudio', true);
        state.reconnectAttempt = 0;
      } catch (err) {
        if (generation !== this.systemGeneration) return;
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[BasilDesktop] System audio reconnect failed: ${message}`);
        state.reconnectInFlight = false;
        setTimeout(() => this.recoverSystemAudio(`reconnect attempt failed: ${message}`), 0);
        return;
      } finally {
        if (generation === this.systemGeneration) state.reconnectInFlight = false;
      }
    })();
  }

  /** `recoverSocketsThatStoppedConfirmingAudio` and `recoverSocketsWhoseAudioIsHeldBack`. */
  private recoverSocketsThatStoppedConfirmingAudio(): void {
    const vm = this.session.vm;
    if (!vm.isRecording || vm.isCapturePaused) return;
    const microphone = this.sources.Microphone;
    const system = this.sources.SystemAudio;
    if (microphone.socket && !microphone.reconnectInFlight && microphone.retention.isStalled()) this.recoverMicrophone('backend stopped confirming microphone audio');
    if (system.socket && !system.reconnectInFlight && system.retention.isStalled()) this.recoverSystemAudio('backend stopped confirming system audio');
    if (microphone.socket && !microphone.reconnectInFlight && microphone.retention.isStarved()) {
      console.warn('[BasilDesktop] microphone audio is captured but not being sent; replacing the socket');
      this.recoverMicrophone('captured microphone audio is not being sent');
    }
    if (system.socket && !system.reconnectInFlight && system.retention.isStarved()) {
      console.warn('[BasilDesktop] system audio is captured but not being sent; replacing the socket');
      this.recoverSystemAudio('captured system audio is not being sent');
    }
  }

  dispose(): void {
    this.terminateAll();
    this.recordingStateChanged(false);
  }
}
