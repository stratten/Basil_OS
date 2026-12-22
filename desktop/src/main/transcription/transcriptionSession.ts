import { randomUUID } from 'node:crypto';
import { MicrophoneStartupCanceledError, type MicrophoneCapture } from '../nativeHelper/microphoneCapture';

export type TranscriptionLifecycle = 'idle' | 'starting' | 'recording' | 'processing' | 'failed';

export interface TranscriptionSocket {
  readonly isConnected: boolean;
  sendText(text: string): boolean;
  send(message: Record<string, unknown>): void;
  sendBinary(data: Buffer): boolean;
  onConnectionChange(listener: (connected: boolean) => void): () => void;
}

export interface TranscriptionAutoCloseSettings {
  autoPaste: boolean;
  autoCloseOnPaste: boolean;
}

export interface TranscriptionSessionDeps {
  socket: TranscriptionSocket;
  capture: MicrophoneCapture;
  frontmostApp: () => Promise<{ appName: string; windowTitle: string }>;
  cachedSettings: () => TranscriptionAutoCloseSettings;
  refreshSettings: () => Promise<TranscriptionAutoCloseSettings>;
  /** `CloseTranscriptionWidgetRequest`. */
  requestClose: () => void;
  setHotkeySuppressed: (suppressed: boolean) => void;
  onRecordingChanged: (isRecording: boolean) => void;
  onChange: () => void;
  onAudioLevel: (level: number) => void;
}

const RECORDING_STARTUP_TIMEOUT_MS = 5_000;
const CONNECTION_TIMEOUT_MS = 5_000;

/** Port of `TranscriptionWidgetViewModel` and its Initialization and Recording extensions; one instance lives between a widget `show()` and `hide()`. */
export class TranscriptionSession {
  lifecycle: TranscriptionLifecycle = 'idle';
  isConnected = false;
  isModelReady = false;
  isModelLoading = false;
  error: string | null = null;
  transcriptionText = 'Initializing transcription service...';
  elapsedSeconds = 0;
  audioLevel = 0;
  pendingAutoStartRecording = false;

  private startupId: string | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  private readonly unsubscribers: Array<() => void> = [];
  private disposed = false;

  constructor(private readonly deps: TranscriptionSessionDeps) {
    this.unsubscribers.push(
      deps.socket.onConnectionChange((connected) => this.handleConnectionChange(connected)),
      deps.capture.onLevel((level) => this.updateAudioLevel(level)),
      deps.capture.onInterrupted((message) => {
        if (this.lifecycle !== 'recording') return;
        this.error = message;
        this.transcriptionText = 'Ready to record';
        this.transition('failed');
      }),
    );
  }

  get isRecording(): boolean {
    return this.lifecycle === 'recording';
  }

  get isProcessing(): boolean {
    return this.lifecycle === 'processing';
  }

  get isStartingRecording(): boolean {
    return this.lifecycle === 'starting' || this.pendingAutoStartRecording;
  }

  get canToggleRecording(): boolean {
    return this.isConnected && this.lifecycle !== 'processing';
  }

  async initialize(autoStartRecording: boolean): Promise<void> {
    if (this.isConnected && this.isModelReady && !this.isModelLoading) return;
    this.error = null;
    this.isModelReady = false;
    this.isModelLoading = false;
    this.transition('idle');
    this.pendingAutoStartRecording = autoStartRecording;
    this.transcriptionText = 'Connecting to server...';
    this.changed();
    const connected = await this.waitForConnection();
    if (this.disposed) return;
    if (!connected) {
      this.pendingAutoStartRecording = false;
      this.isModelLoading = false;
      this.error = 'Initialization failed: The connection to the server timed out.';
      this.transcriptionText = 'Initialization failed';
      this.changed();
      return;
    }
    this.isConnected = true;
    this.transcriptionText = 'Loading transcription model...';
    this.isModelLoading = true;
    this.changed();
    if (!this.deps.socket.sendText('init_transcription')) {
      this.handleEvent('transcription_failed', { data: 'Not connected to server' });
      this.pendingAutoStartRecording = false;
      return;
    }
    if (this.pendingAutoStartRecording) {
      this.pendingAutoStartRecording = false;
      await this.startRecording();
    }
  }

  async toggleRecording(): Promise<void> {
    switch (this.lifecycle) {
      case 'starting':
        this.cancelRecordingStartup();
        return;
      case 'recording':
        this.stopRecording();
        return;
      case 'idle':
      case 'failed':
        await this.startRecording();
        return;
      case 'processing':
        return;
    }
  }

  async startRecording(): Promise<void> {
    if (!this.isConnected) {
      this.error = 'Cannot start recording - waiting for connection';
      this.changed();
      return;
    }
    if (this.lifecycle !== 'idle' && this.lifecycle !== 'failed') return;
    this.error = null;
    this.transcriptionText = 'Starting microphone...';
    this.transition('starting');
    const startupId = randomUUID();
    this.startupId = startupId;
    this.clearWatchdog();
    this.watchdog = setTimeout(() => this.handleStartupTimeout(startupId), RECORDING_STARTUP_TIMEOUT_MS);
    try {
      await this.deps.capture.start('transcription');
      if (this.startupId !== startupId || (this.lifecycle as TranscriptionLifecycle) !== 'starting') {
        this.deps.capture.stop();
        return;
      }
      this.startupId = null;
      this.clearWatchdog();
      this.transcriptionText = 'Recording in progress...';
      this.transition('recording');
    } catch (error) {
      if (this.startupId !== startupId) return;
      if (error instanceof MicrophoneStartupCanceledError) {
        this.completeSilentStartupCancellation();
        return;
      }
      this.startupId = null;
      this.clearWatchdog();
      this.error = error instanceof Error ? error.message : String(error);
      this.transcriptionText = 'Ready to record';
      this.transition('failed');
    }
  }

  cancelRecordingStartup(): void {
    const hadPendingAutoStart = this.pendingAutoStartRecording;
    this.pendingAutoStartRecording = false;
    if (this.lifecycle !== 'starting') {
      if (hadPendingAutoStart) {
        this.error = null;
        this.changed();
      }
      return;
    }
    this.startupId = null;
    this.clearWatchdog();
    this.deps.capture.cancelStartup();
    this.completeSilentStartupCancellation();
  }

  stopRecording(): void {
    if (this.lifecycle !== 'recording') return;
    if (!this.deps.capture.hasCapturedAudio) {
      this.deps.capture.stop();
      this.elapsedSeconds = 0;
      this.updateAudioLevel(0);
      this.error = 'No audio was captured. Try recording again.';
      this.transcriptionText = 'No audio captured';
      this.transition('failed');
      return;
    }
    this.transition('processing');
    this.elapsedSeconds = 0;
    this.updateAudioLevel(0);
    this.transcriptionText = 'Processing transcription...';
    this.changed();
    const audio = this.deps.capture.stop();
    void this.sendAudio(audio);
  }

  async cancelRecording(): Promise<void> {
    if (this.lifecycle === 'starting') {
      this.cancelRecordingStartup();
      return;
    }
    if (this.lifecycle !== 'recording') return;
    const shouldAutoClose = this.deps.cachedSettings().autoCloseOnPaste;
    this.transition('idle');
    this.deps.capture.stop();
    this.elapsedSeconds = 0;
    this.updateAudioLevel(0);
    this.transcriptionText = 'Recording canceled';
    this.changed();
    this.handleEvent('transcription_canceled', {});
    if (shouldAutoClose) {
      setTimeout(() => this.deps.requestClose(), 500);
    }
  }

  clearTranscription(): void {
    if (this.isRecording) this.transcriptionText = 'Recording in progress...';
    else if (this.isProcessing) this.transcriptionText = 'Processing transcription...';
    else this.transcriptionText = 'Ready to record';
    this.error = null;
    this.changed();
  }

  /** The backend's `{event, data}` broadcasts, plus the host's own `transcription_canceled`. */
  handleEvent(event: string, json: Record<string, unknown>): void {
    if (this.disposed) return;
    switch (event) {
      case 'transcription_started':
        this.deps.setHotkeySuppressed(true);
        if (!this.isRecording) return;
        this.transcriptionText = 'Recording in progress...';
        break;
      case 'transcription_progress': {
        if (this.lifecycle !== 'processing') return;
        const payload = (json.data && typeof json.data === 'object' ? json.data : json) as Record<string, unknown>;
        const current = payload.current_time_seconds;
        const duration = payload.audio_duration_seconds;
        if (typeof payload.message === 'string' && payload.message) {
          this.transcriptionText = payload.message;
        } else if (typeof current === 'number' && typeof duration === 'number' && duration > 0) {
          this.transcriptionText = `Transcribing with Parakeet: ${current.toFixed(1)}s / ${duration.toFixed(1)}s`;
        } else {
          return;
        }
        break;
      }
      case 'transcription_canceled':
        this.deps.setHotkeySuppressed(false);
        this.transcriptionText = 'Recording canceled';
        this.transition('idle');
        setTimeout(() => {
          if (this.disposed || this.transcriptionText !== 'Recording canceled') return;
          this.transcriptionText = 'Ready to record';
          this.changed();
        }, 1_500);
        break;
      case 'transcription_completed': {
        if (typeof json.flowContext === 'string' || typeof json.data !== 'string') return;
        this.transcriptionText = json.data;
        this.transition('idle');
        this.deps.setHotkeySuppressed(false);
        void this.autoCloseAfterCompletion();
        break;
      }
      case 'transcription_failed': {
        if (typeof json.data !== 'string') return;
        const modelFailedDuringRecording = this.isModelLoading && this.lifecycle === 'recording';
        this.error = `Error: ${json.data}`;
        this.isModelLoading = false;
        this.pendingAutoStartRecording = false;
        this.deps.setHotkeySuppressed(false);
        if (!modelFailedDuringRecording) this.transition('failed');
        break;
      }
      case 'transcription_model_ready':
      case 'model_ready':
        this.isModelReady = true;
        this.isModelLoading = false;
        break;
      default:
        return;
    }
    this.changed();
  }

  /** `cleanup()`, run when the widget hides. */
  dispose(): void {
    if (this.lifecycle === 'starting') this.cancelRecordingStartup();
    if (this.isRecording) this.stopRecording();
    this.disposed = true;
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
    this.clearWatchdog();
    this.stopElapsedTimer();
    this.isConnected = false;
    this.isModelReady = false;
    this.isModelLoading = false;
    if (this.lifecycle !== 'processing') this.lifecycle = 'idle';
    this.error = null;
    this.audioLevel = 0;
    this.transcriptionText = 'Initializing transcription service...';
  }

  private async sendAudio(audio: Buffer): Promise<void> {
    const context = await this.deps.frontmostApp().catch(() => ({ appName: '', windowTitle: '' }));
    const socket = this.deps.socket;
    if (!socket.isConnected) {
      this.handleEvent('transcription_failed', { data: 'Not connected to server' });
      return;
    }
    socket.send({ type: 'context_info', app_name: context.appName, window_title: context.windowTitle, task_category: '', chunk_id: randomUUID() });
    socket.sendBinary(audio);
  }

  private async autoCloseAfterCompletion(): Promise<void> {
    const settings = await this.deps.refreshSettings().catch(() => this.deps.cachedSettings());
    if (!settings.autoPaste || !settings.autoCloseOnPaste) return;
    setTimeout(() => this.deps.requestClose(), 250);
  }

  private handleStartupTimeout(startupId: string): void {
    if (this.startupId !== startupId || this.lifecycle !== 'starting') return;
    this.startupId = null;
    this.watchdog = null;
    this.deps.capture.cancelStartup();
    this.error = 'Microphone recording did not start in time.';
    this.transcriptionText = 'Ready to record';
    this.transition('failed');
  }

  private completeSilentStartupCancellation(): void {
    this.startupId = null;
    this.clearWatchdog();
    this.error = null;
    this.transcriptionText = 'Ready to record';
    this.transition('idle');
  }

  private handleConnectionChange(connected: boolean): void {
    if (this.disposed) return;
    this.isConnected = connected;
    if (connected) {
      this.changed();
      return;
    }
    this.deps.setHotkeySuppressed(false);
    this.pendingAutoStartRecording = false;
    this.isModelReady = false;
    this.isModelLoading = false;
    switch (this.lifecycle) {
      case 'starting':
        this.cancelRecordingStartup();
        this.error = 'Connection lost before microphone recording started.';
        this.transition('failed');
        break;
      case 'recording':
        this.deps.capture.stop();
        this.error = 'Connection lost before transcription could be sent.';
        this.transition('failed');
        break;
      case 'processing':
        this.error = 'Connection lost before transcription completed.';
        this.transition('failed');
        break;
      default:
        break;
    }
    this.transcriptionText = 'Disconnected from server...';
    this.changed();
  }

  private waitForConnection(): Promise<boolean> {
    if (this.deps.socket.isConnected) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        unsubscribe();
        resolve(false);
      }, CONNECTION_TIMEOUT_MS);
      const unsubscribe = this.deps.socket.onConnectionChange((connected) => {
        if (!connected) return;
        clearTimeout(timer);
        unsubscribe();
        resolve(true);
      });
    });
  }

  private transition(lifecycle: TranscriptionLifecycle): void {
    const wasRecording = this.isRecording;
    this.lifecycle = lifecycle;
    if (wasRecording !== this.isRecording) {
      if (this.isRecording) this.startElapsedTimer();
      else this.stopElapsedTimer();
      this.deps.onRecordingChanged(this.isRecording);
    }
    this.changed();
  }

  private startElapsedTimer(): void {
    this.stopElapsedTimer();
    this.elapsedSeconds = 0;
    this.elapsedTimer = setInterval(() => {
      this.elapsedSeconds += 1;
      this.changed();
    }, 1_000);
  }

  private stopElapsedTimer(): void {
    if (this.elapsedTimer) clearInterval(this.elapsedTimer);
    this.elapsedTimer = null;
  }

  private clearWatchdog(): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = null;
  }

  private updateAudioLevel(level: number): void {
    this.audioLevel = Math.max(0, Math.min(1, level));
    this.deps.onAudioLevel(this.audioLevel);
  }

  private changed(): void {
    if (!this.disposed) this.deps.onChange();
  }
}
