const SAMPLE_RATE_HZ = 16_000;
const SILENCE_FLOOR_DECIBELS = -50;

export const MICROPHONE_ACCESS_DENIED_MESSAGE = 'Microphone access is off for Basil. Turn it on in System Settings, Privacy and Security, Microphone';
export const MICROPHONE_NO_INPUT_MESSAGE = 'No microphone input is available. Connect a microphone or choose an input in System Settings, Sound, Input';

export interface HelperAudioStream {
  streamId: number;
  socketPath: string;
  microphoneActive: boolean;
}

export interface HelperAudioFrame {
  track: number;
  samples: Float32Array;
}

export interface HelperAudioPipe {
  disconnect(): void;
}

/** The helper's audio-stream RPCs and its frame socket, shared by the microphone and system-audio engines. */
export interface HelperAudioStreamDeps {
  startStream(sampleRateHz: number, captureMicrophone: boolean): Promise<HelperAudioStream>;
  stopStream(streamId: number): Promise<void>;
  connectPipe(socketPath: string, onFrame: (frame: HelperAudioFrame) => void, onError: (error: Error) => void): HelperAudioPipe;
}

const uptime = () => performance.now() / 1000;

/** `AudioLevelNormalizer.normalizedLevel`: RMS in decibels mapped from -50 dB to 0 dB onto 0 to 1. */
export function normalizedLevel(sumOfSquares: number, sampleCount: number): number {
  if (sampleCount <= 0 || !Number.isFinite(sumOfSquares) || sumOfSquares <= 0) return 0;
  const rms = Math.sqrt(sumOfSquares / sampleCount);
  const decibels = 20 * Math.log10(Math.max(rms, Number.MIN_VALUE));
  return Math.max(0, Math.min(1, (decibels - SILENCE_FLOOR_DECIBELS) / -SILENCE_FLOOR_DECIBELS));
}

/** Converts helper Float32 samples to the 16 kHz mono Int16 the backend expects, clamping out-of-range and non-finite values. */
export function int16Samples(samples: Float32Array): Buffer {
  const out = Buffer.alloc(samples.length * 2);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    const safe = Number.isFinite(sample) ? Math.min(1, Math.max(-1, sample)) : 0;
    out.writeInt16LE(Math.trunc(safe * 32767), index * 2);
  }
  return out;
}

/** Port of `CaptureLivenessTracker`: how long an armed engine has gone without delivering a buffer. */
export class CaptureLivenessTracker {
  private armedAt: number | null = null;
  private lastActivityAt: number | null = null;

  arm(): void {
    this.armedAt = uptime();
    this.lastActivityAt = null;
  }

  disarm(): void {
    this.armedAt = null;
    this.lastActivityAt = null;
  }

  markActivity(): void {
    if (this.armedAt !== null) this.lastActivityAt = uptime();
  }

  stallDuration(): number | null {
    if (this.armedAt === null) return null;
    return Math.max(0, uptime() - (this.lastActivityAt ?? this.armedAt));
  }

  get hasReceivedActivitySinceArming(): boolean {
    return this.armedAt !== null && this.lastActivityAt !== null;
  }
}

/** Port of `SilentInputTracker`: how long the microphone has delivered nothing but exact zeros, which means the input is withheld, not that the room is quiet. */
export class SilentInputTracker {
  private isArmed = false;
  private silentSince: number | null = null;
  private heardSignal = false;

  arm(): void {
    this.isArmed = true;
    this.silentSince = null;
    this.heardSignal = false;
  }

  disarm(): void {
    this.isArmed = false;
    this.silentSince = null;
    this.heardSignal = false;
  }

  markBuffer(isSilent: boolean): void {
    if (!this.isArmed) return;
    if (isSilent) {
      if (this.silentSince === null) this.silentSince = uptime();
    } else {
      this.silentSince = null;
      this.heardSignal = true;
    }
  }

  silenceDuration(): number | null {
    if (!this.isArmed || this.silentSince === null) return null;
    return Math.max(0, uptime() - this.silentSince);
  }

  get hasHeardSignalSinceArming(): boolean {
    return this.isArmed && this.heardSignal;
  }

  static isDigitalSilence(data: Buffer): boolean {
    if (data.length === 0) return false;
    for (let offset = 0; offset + 1 < data.length; offset += 2) {
      if (data.readInt16LE(offset) !== 0) return false;
    }
    return true;
  }
}

/** Port of `SilentInputPolicy`: reclaim after 8 s of digital silence, warn after three failed reclaims, then retry every 30 s. */
export const silentInputPolicy = {
  silenceBeforeReclaim: 8,
  attemptsBeforeWarning: 3,
  silenceBeforeReclaimWhileWarning: 30,
  shouldWarn(silentFor: number | null, attempts: number): boolean {
    if (silentFor === null) return false;
    return attempts >= this.attemptsBeforeWarning && silentFor >= this.silenceBeforeReclaim;
  },
  shouldReclaim(silentFor: number | null, attempts: number): boolean {
    if (silentFor === null) return false;
    const threshold = attempts >= this.attemptsBeforeWarning ? this.silenceBeforeReclaimWhileWarning : this.silenceBeforeReclaim;
    return silentFor >= threshold;
  },
};

export class MicrophoneStartError extends Error {}

export interface MicrophoneEngineEvents {
  /** One converted buffer: Int16 audio and the frame count it holds. */
  chunk(data: Buffer, frameCount: number): void;
  level(level: number): void;
}

/** The `AVAudioEngine` the Notetaker records the microphone with, running in the native helper. */
export class MeetingMicrophoneEngine {
  readonly liveness = new CaptureLivenessTracker();
  readonly silence = new SilentInputTracker();
  private stream: HelperAudioStream | null = null;
  private pipe: HelperAudioPipe | null = null;
  private generation = 0;

  constructor(
    private readonly deps: HelperAudioStreamDeps,
    private readonly events: MicrophoneEngineEvents,
  ) {}

  get isRunning(): boolean {
    return this.stream !== null;
  }

  /** `setupAudioEngine`: starts capture, then arms the liveness and silence trackers. */
  async start(): Promise<void> {
    this.stop();
    const generation = ++this.generation;
    const stream = await this.deps.startStream(SAMPLE_RATE_HZ, true);
    if (generation !== this.generation) {
      void this.deps.stopStream(stream.streamId).catch(() => undefined);
      return;
    }
    if (!stream.microphoneActive) {
      void this.deps.stopStream(stream.streamId).catch(() => undefined);
      throw new MicrophoneStartError(MICROPHONE_NO_INPUT_MESSAGE);
    }
    this.stream = stream;
    this.pipe = this.deps.connectPipe(
      stream.socketPath,
      (frame) => {
        if (generation !== this.generation || frame.track !== 0) return;
        this.handleSamples(frame.samples);
      },
      () => undefined,
    );
    this.liveness.arm();
    this.silence.arm();
  }

  /** `stopMicrophoneAudioEngine`'s engine teardown. */
  stop(): void {
    this.generation += 1;
    this.liveness.disarm();
    this.silence.disarm();
    this.pipe?.disconnect();
    this.pipe = null;
    const stream = this.stream;
    this.stream = null;
    if (stream) void this.deps.stopStream(stream.streamId).catch(() => undefined);
  }

  private handleSamples(samples: Float32Array): void {
    this.liveness.markActivity();
    if (samples.length === 0) return;
    const data = int16Samples(samples);
    this.silence.markBuffer(SilentInputTracker.isDigitalSilence(data));
    let sumOfSquares = 0;
    for (let offset = 0; offset + 1 < data.length; offset += 2) {
      const sample = data.readInt16LE(offset) / 32767;
      sumOfSquares += sample * sample;
    }
    this.events.level(normalizedLevel(sumOfSquares, samples.length));
    this.events.chunk(data, samples.length);
  }
}
