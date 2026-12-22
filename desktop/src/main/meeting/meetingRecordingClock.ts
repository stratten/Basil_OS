import type { AudioSource } from './meetingTranscript';

const MARKER_INTERVAL_SECONDS = 2;

/** Port of `RecordingClock`: meeting-elapsed capture time for one recording part, excluding paused spans, on a monotonic clock. */
export class MeetingRecordingClock {
  private accumulatedSeconds = 0;
  private runningSince: number | null = null;
  private hasStarted = false;
  private isStopped = false;
  private lastMarkerElapsed = new Map<AudioSource, number>();

  constructor(private readonly now: () => number = () => performance.now() / 1000) {}

  start(): void {
    this.accumulatedSeconds = 0;
    this.runningSince = this.now();
    this.hasStarted = true;
    this.isStopped = false;
    this.lastMarkerElapsed.clear();
  }

  pause(): void {
    if (this.isStopped || this.runningSince === null) return;
    this.accumulatedSeconds += Math.max(0, this.now() - this.runningSince);
    this.runningSince = null;
  }

  resume(): void {
    if (!this.hasStarted || this.isStopped || this.runningSince !== null) return;
    this.runningSince = this.now();
  }

  /** Freezes the elapsed value so post-stop work still reads the part's final length. */
  stop(): void {
    if (this.runningSince !== null) this.accumulatedSeconds += Math.max(0, this.now() - this.runningSince);
    this.runningSince = null;
    this.isStopped = this.hasStarted;
  }

  elapsedSeconds(): number {
    if (this.runningSince === null) return this.accumulatedSeconds;
    return this.accumulatedSeconds + Math.max(0, this.now() - this.runningSince);
  }

  get isRunning(): boolean {
    return this.runningSince !== null;
  }

  /** Forgets the last clock marker for a source so its next chunk carries a fresh one. */
  resetMarker(source: AudioSource): void {
    this.lastMarkerElapsed.delete(source);
  }

  /** True when a clock marker should precede the chunk that starts at `elapsed`; markers are spaced two seconds apart per source. */
  claimMarker(source: AudioSource, elapsed: number): boolean {
    if (this.runningSince === null || !Number.isFinite(elapsed)) return false;
    const last = this.lastMarkerElapsed.get(source);
    if (last !== undefined && elapsed - last < MARKER_INTERVAL_SECONDS) return false;
    this.lastMarkerElapsed.set(source, elapsed);
    return true;
  }
}

export function streamClockMarkerMessage(elapsedSeconds: number): string {
  return `{"type":"native_stream_clock","elapsed_seconds":${Math.max(0, elapsedSeconds).toFixed(4)}}`;
}

export function nativeStreamTimingMessage(offsetSeconds: number): string {
  return `{"type":"native_stream_timing","stream_offset_seconds":${Math.max(0, offsetSeconds).toFixed(4)}}`;
}

export function captureStateControlMessage(paused: boolean): string {
  return `{"type":"native_capture_state","paused":${paused ? 'true' : 'false'}}`;
}

/** `ReconnectBackoffPolicy`: 1, 2, 4, and 8 seconds, then every 10 seconds, giving up after 360 attempts. */
export const RECONNECT_MAX_ATTEMPTS = 360;

export function reconnectDelaySeconds(attempt: number): number {
  if (attempt <= 0) return 0;
  return Math.min(2 ** Math.min(attempt - 1, 5), 10);
}
