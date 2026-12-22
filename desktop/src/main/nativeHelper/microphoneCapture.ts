export type MicrophonePermission = 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';

export interface MicrophoneStream {
  streamId: number;
  socketPath: string;
  microphoneActive: boolean;
}

export interface MicrophonePipe {
  disconnect(): void;
}

export interface MicrophoneCaptureDeps {
  permissionStatus: () => MicrophonePermission;
  requestPermission: () => Promise<boolean>;
  startStream: (sampleRateHz: number) => Promise<MicrophoneStream>;
  stopStream: (streamId: number) => Promise<void>;
  connectPipe: (socketPath: string, onSamples: (samples: Float32Array) => void, onError: (error: Error) => void) => MicrophonePipe;
}

export class MicrophoneCaptureError extends Error {}

export class MicrophoneStartupCanceledError extends Error {
  constructor() {
    super('Recording startup was canceled.');
  }
}

/** The exact wording the transcription widget turns into a System Settings link. */
export const MICROPHONE_PERMISSION_MESSAGE = 'Microphone access required. Click here to open System Settings.';
const SAMPLE_RATE_HZ = 16_000;
const LEVEL_UPDATE_INTERVAL_MS = 100;

/** `calculateAudioLevel`: RMS in decibels, with -50 dB as silence and 0 dB as full scale. */
export function normalizedAudioLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  const rms = Math.sqrt(sum / samples.length);
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(1, (db + 50) / 50));
}

/** `AudioCaptureService.activeRecordingOwnersByInstance`: one microphone recording at a time across every Basil surface. */
export class RecordingOwnerRegistry {
  private readonly owners = new Map<MicrophoneCapture, string>();
  private readonly listeners = new Set<(owners: string[]) => void>();

  reserve(capture: MicrophoneCapture, owner: string): void {
    if (this.owners.has(capture)) throw new MicrophoneCaptureError('Audio recording is already starting or active.');
    if (this.owners.size > 0) throw new MicrophoneCaptureError(`Microphone is already in use by ${this.activeOwners().join(', ')}.`);
    this.owners.set(capture, owner);
    this.notify();
  }

  release(capture: MicrophoneCapture): void {
    if (this.owners.delete(capture)) this.notify();
  }

  activeOwners(): string[] {
    return [...new Set(this.owners.values())].sort();
  }

  onChange(listener: (owners: string[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    const owners = this.activeOwners();
    for (const listener of this.listeners) listener(owners);
  }
}

/** Port of `AudioCaptureService`: captures 16 kHz mono float32 through the native helper and keeps the whole recording for one send. */
export class MicrophoneCapture {
  private stream: MicrophoneStream | null = null;
  private pipe: MicrophonePipe | null = null;
  private chunks: Float32Array[] = [];
  private sampleCount = 0;
  private startGeneration = 0;
  private startingGeneration: number | null = null;
  private firstBuffer: { resolve: () => void; reject: (error: Error) => void } | null = null;
  private recording = false;
  private lastLevelAt = 0;
  private readonly levelListeners = new Set<(level: number) => void>();
  private readonly interruptionListeners = new Set<(message: string) => void>();

  constructor(
    private readonly deps: MicrophoneCaptureDeps,
    private readonly registry: RecordingOwnerRegistry,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get isRecording(): boolean {
    return this.recording;
  }

  get isStarting(): boolean {
    return this.startingGeneration !== null;
  }

  get hasCapturedAudio(): boolean {
    return this.sampleCount > 0;
  }

  onLevel(listener: (level: number) => void): () => void {
    this.levelListeners.add(listener);
    return () => this.levelListeners.delete(listener);
  }

  /** The microphone stopped on its own while recording, as `AudioCaptureService.isRecording` dropping does. */
  onInterrupted(listener: (message: string) => void): () => void {
    this.interruptionListeners.add(listener);
    return () => this.interruptionListeners.delete(listener);
  }

  /** Resolves once the first captured buffer arrives, so "Recording" is only shown when audio is really flowing. */
  async start(owner: string): Promise<void> {
    if (this.startingGeneration !== null || this.recording) {
      throw new MicrophoneCaptureError('Audio recording is already starting or active.');
    }
    this.registry.reserve(this, owner);
    const generation = ++this.startGeneration;
    this.startingGeneration = generation;
    this.resetBuffer();
    try {
      await this.ensurePermission();
      this.assertCurrent(generation);
      const stream = await this.deps.startStream(SAMPLE_RATE_HZ);
      if (this.startingGeneration !== generation) {
        await this.deps.stopStream(stream.streamId).catch(() => {});
        throw new MicrophoneStartupCanceledError();
      }
      this.stream = stream;
      if (!stream.microphoneActive) throw new MicrophoneCaptureError('The microphone could not be started.');
      const firstBuffer = new Promise<void>((resolve, reject) => {
        this.firstBuffer = { resolve, reject };
      });
      this.pipe = this.deps.connectPipe(
        stream.socketPath,
        (samples) => this.handleSamples(samples),
        (error) => this.handlePipeError(generation, error),
      );
      this.recording = true;
      await firstBuffer;
      this.assertCurrent(generation);
      this.startingGeneration = null;
    } catch (error) {
      if (this.startGeneration === generation) {
        this.startingGeneration = null;
        this.teardown();
      }
      throw error;
    }
  }

  cancelStartup(): void {
    if (this.startingGeneration === null) return;
    this.startingGeneration = null;
    const waiter = this.firstBuffer;
    this.firstBuffer = null;
    waiter?.reject(new MicrophoneStartupCanceledError());
    this.teardown();
  }

  /** Stops the microphone and hands back the recording as little-endian float32 bytes. */
  stop(): Buffer {
    if (this.startingGeneration !== null) {
      this.cancelStartup();
      return Buffer.alloc(0);
    }
    if (!this.recording) return Buffer.alloc(0);
    const audio = Buffer.alloc(this.sampleCount * 4);
    let offset = 0;
    for (const chunk of this.chunks) {
      for (const sample of chunk) {
        audio.writeFloatLE(sample, offset);
        offset += 4;
      }
    }
    this.teardown();
    return audio;
  }

  private async ensurePermission(): Promise<void> {
    const status = this.deps.permissionStatus();
    if (status === 'granted') return;
    if (status === 'not-determined' && (await this.deps.requestPermission())) return;
    throw new MicrophoneCaptureError(MICROPHONE_PERMISSION_MESSAGE);
  }

  private assertCurrent(generation: number): void {
    if (this.startingGeneration !== generation) throw new MicrophoneStartupCanceledError();
  }

  private handleSamples(samples: Float32Array): void {
    if (!this.recording || samples.length === 0) return;
    this.chunks.push(samples);
    this.sampleCount += samples.length;
    const now = this.now();
    if (now - this.lastLevelAt >= LEVEL_UPDATE_INTERVAL_MS) {
      this.lastLevelAt = now;
      const level = normalizedAudioLevel(samples);
      for (const listener of this.levelListeners) listener(level);
    }
    const waiter = this.firstBuffer;
    this.firstBuffer = null;
    waiter?.resolve();
  }

  private handlePipeError(generation: number, error: Error): void {
    if (this.startGeneration !== generation || !this.recording) return;
    const waiter = this.firstBuffer;
    this.firstBuffer = null;
    if (waiter) {
      waiter.reject(new MicrophoneCaptureError(error.message));
      return;
    }
    this.teardown();
    for (const listener of this.interruptionListeners) listener('Microphone recording was interrupted.');
  }

  private resetBuffer(): void {
    this.chunks = [];
    this.sampleCount = 0;
    this.lastLevelAt = 0;
  }

  private teardown(): void {
    this.recording = false;
    this.pipe?.disconnect();
    this.pipe = null;
    const stream = this.stream;
    this.stream = null;
    if (stream) void this.deps.stopStream(stream.streamId).catch(() => {});
    this.resetBuffer();
    for (const listener of this.levelListeners) listener(0);
    this.registry.release(this);
  }
}
