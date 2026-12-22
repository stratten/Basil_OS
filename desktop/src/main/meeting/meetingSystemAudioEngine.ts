import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { MeetingSession } from './meetingSession';
import { int16Samples, normalizedLevel, type HelperAudioPipe, type HelperAudioStream, type HelperAudioStreamDeps } from './meetingMicrophoneEngine';

type JsonRecord = Record<string, unknown>;

const CHUNK_SIZE_BYTES = 3200;
const BYTES_PER_SECOND = 32_000;
const PROCESS_POLL_MS = 1_000;
const METER_SMOOTHING = 0.15;
const MAX_LEVEL_JUMP = 0.3;
const METER_UPDATE_DIVIDER = 3;
const NOISE_GATE_CALIBRATION_COUNT = 30;
const NOISE_GATE_ALLOWANCE = 0.03;

export interface SystemAudioHelperDeps extends HelperAudioStreamDeps {
  listProcesses(): Promise<JsonRecord[]>;
  startSystemAudio(params: { streamId: number; mode: 'globalOutput' | 'selectedProcess'; pid?: number; processName?: string; backupDirectory: string }): Promise<{ sourceName: string; backupFile: string }>;
  stopSystemAudio(streamId: number): Promise<void>;
}

export interface SystemAudioEngineEvents {
  /** One 100 ms Int16 chunk and where it starts on the recording clock. */
  chunk(data: Buffer, startElapsed: number): void;
  /** The selected-process tap stopped yielding readable buffers. */
  recorderFailed(message: string): void;
  elapsedSeconds(): number;
}

/** Port of `SystemAudioNoiseGate`: calibrates a baseline from the first 30 levels, then reports only what rises above it. */
class SystemAudioNoiseGate {
  private calibration: number[] = [];
  private baseline: number | null = null;

  reset(): void {
    this.calibration = [];
    this.baseline = null;
  }

  filteredLevel(rawLevel: number): number {
    const level = Math.min(1, Math.max(0, rawLevel));
    if (this.baseline === null) {
      this.calibration.push(level);
      if (this.calibration.length === NOISE_GATE_CALIBRATION_COUNT) {
        const sorted = [...this.calibration].sort((a, b) => a - b);
        const middle = Math.floor(sorted.length / 2);
        this.baseline = sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
        this.calibration = [];
      }
      return 0;
    }
    const threshold = Math.min(1, this.baseline + NOISE_GATE_ALLOWANCE);
    if (level <= threshold || threshold >= 1) return 0;
    return (level - threshold) / (1 - threshold);
  }
}

/** `URL.documentsDirectory/Basil/Recordings/<uuid>`: where a recording part's system-audio backup is written. */
export function newSystemAudioBackupDirectory(): string {
  return path.join(os.homedir(), 'Documents', 'Basil', 'Recordings', randomUUID());
}

/** Port of `+SystemAudio`'s `SystemAudioState`, the process list, and the process and global-output tap recorders. */
export class MeetingSystemAudioEngine {
  private stream: HelperAudioStream | null = null;
  private pipe: HelperAudioPipe | null = null;
  private recorderActive = false;
  private generation = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private lastSelectedProcessId: number | null = null;
  private currentDirectory: string | null = null;
  /** The tapped process to restore on resume; null while paused means global output. */
  private pausedProcess: JsonRecord | null = null;
  private pausedDirectory: string | null = null;
  private tappedProcess: JsonRecord | null = null;
  private previousLevel = 0;
  private meterCounter = 0;
  private readonly noiseGate = new SystemAudioNoiseGate();
  private disposed = false;

  constructor(
    private readonly session: MeetingSession,
    private readonly deps: SystemAudioHelperDeps,
    private readonly events: SystemAudioEngineEvents,
  ) {}

  dispose(): void {
    this.disposed = true;
    this.stopPolling();
    this.stop();
  }

  /** `isSystemAudioCaptureActive`'s recorder half. */
  get isCapturing(): boolean {
    return this.recorderActive;
  }

  /** The process whose tap is recording, or was before a pause; its name labels the system-audio socket. */
  get tappedProcessName(): string | null {
    const process = this.tappedProcess ?? this.pausedProcess;
    return typeof process?.name === 'string' ? process.name : null;
  }

  selectedProcess(): JsonRecord | null {
    const id = this.session.vm.selectedAudioProcessId;
    if (id === null) return null;
    return this.allProcesses().find((process) => process.id === id) ?? null;
  }

  private allProcesses(): JsonRecord[] {
    return this.session.vm.availableAudioProcesses.flatMap((group) => (Array.isArray(group.processes) ? (group.processes as JsonRecord[]) : []));
  }

  /** `setupSystemAudio`: the first list load, then polling while no process is selected. */
  async activate(): Promise<void> {
    // Every platform helper can capture system audio, so the feature starts out available and is withdrawn only when the helper cannot list programs here (for example PipeWire is not running, or the helper predates system audio).
    this.session.vm.isSystemAudioAvailable = true;
    const listed = await this.refreshProcesses();
    if (!listed && !this.disposed) this.session.vm.isSystemAudioAvailable = false;
    this.updatePolling();
  }

  /** Reads the program list from the helper. False when the helper could not provide one. */
  async refreshProcesses(): Promise<boolean> {
    let groups: JsonRecord[];
    try {
      groups = await this.deps.listProcesses();
    } catch (err) {
      console.warn('[BasilDesktop] Error reading process list:', err instanceof Error ? err.message : String(err));
      return false;
    }
    if (this.disposed) return false;
    const vm = this.session.vm;
    vm.availableAudioProcesses = groups;
    if (vm.selectedAudioProcessId === null && this.lastSelectedProcessId !== null) {
      const restored = this.allProcesses().find((process) => process.id === this.lastSelectedProcessId);
      if (restored) vm.selectedAudioProcessId = this.lastSelectedProcessId;
    }
    return true;
  }

  /** The process-group timer runs while no process is selected, the way the Swift selection observer stops and restarts it. */
  updatePolling(): void {
    const shouldPoll = !this.disposed && this.session.vm.isSystemAudioAvailable && this.session.vm.selectedAudioProcessId === null;
    if (shouldPoll && !this.pollTimer) {
      this.pollTimer = setInterval(() => void this.refreshProcesses(), PROCESS_POLL_MS);
    } else if (!shouldPoll) {
      this.stopPolling();
    }
  }

  stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  /** `setSelectedAudioProcess`: choosing a process switches capture to it. */
  setSelectedProcess(process: JsonRecord | null): void {
    const vm = this.session.vm;
    const id = typeof process?.id === 'number' ? process.id : null;
    if (id !== null) vm.systemAudioCaptureMode = 'selectedProcess';
    this.lastSelectedProcessId = id;
    vm.selectedAudioProcessId = id;
    this.updatePolling();
  }

  /** Starts the chosen tap into `directory` and streams it; returns the source name the socket is labeled with. */
  async start(target: { mode: 'globalOutput' } | { mode: 'selectedProcess'; process: JsonRecord }, directory: string): Promise<string> {
    this.stopCapture();
    const generation = ++this.generation;
    const stream = await this.deps.startStream(16_000, false);
    if (generation !== this.generation) {
      void this.deps.stopStream(stream.streamId).catch(() => undefined);
      throw new Error('System audio capture was stopped while it was starting.');
    }
    this.stream = stream;
    this.resetMeter();
    this.pipe = this.deps.connectPipe(
      stream.socketPath,
      (frame) => {
        if (generation !== this.generation || frame.track !== 1) return;
        this.handleSamples(frame.samples);
      },
      () => undefined,
    );
    try {
      const params =
        target.mode === 'globalOutput'
          ? { streamId: stream.streamId, mode: 'globalOutput' as const, backupDirectory: directory }
          : {
              streamId: stream.streamId,
              mode: 'selectedProcess' as const,
              pid: Number(target.process.id),
              processName: typeof target.process.name === 'string' ? target.process.name : undefined,
              backupDirectory: directory,
            };
      const started = await this.deps.startSystemAudio(params);
      if (generation !== this.generation) throw new Error('System audio capture was stopped while it was starting.');
      this.recorderActive = true;
      this.currentDirectory = directory;
      this.tappedProcess = target.mode === 'selectedProcess' ? target.process : null;
      return started.sourceName;
    } catch (err) {
      if (generation === this.generation) this.stopCapture();
      throw err;
    }
  }

  /** `suspendSystemAudioCapture`: stops the tap for a pause, keeping the backup folder so resumed segments land beside the first. */
  suspend(): void {
    if (!this.recorderActive || this.currentDirectory === null) return;
    this.pausedDirectory = this.currentDirectory;
    this.pausedProcess = this.tappedProcess;
    this.stopCapture();
  }

  /** `resumeSystemAudioCapture`: restarts the tap stopped by `suspend` into the same folder. */
  async resume(): Promise<void> {
    const directory = this.pausedDirectory;
    if (directory === null) return;
    const process = this.pausedProcess;
    this.pausedDirectory = null;
    this.pausedProcess = null;
    await this.start(process ? { mode: 'selectedProcess', process } : { mode: 'globalOutput' }, directory);
  }

  /** `handleSelectedProcessRecorderFailure`'s capture teardown. */
  stopAfterRecorderFailure(): void {
    this.stopCapture();
    this.tappedProcess = null;
  }

  /** `stopSystemAudioRecording`. */
  stop(): void {
    this.pausedDirectory = null;
    this.pausedProcess = null;
    this.stopCapture();
    this.tappedProcess = null;
    this.currentDirectory = null;
  }

  /** Backup folders a canceled part should delete: only per-recording folders directly under `Documents/Basil/Recordings`. */
  backupDirectoriesForCancel(): string[] {
    const candidates = [this.currentDirectory, this.pausedDirectory].filter((dir): dir is string => dir !== null);
    return [...new Set(candidates)].filter((dir) => path.basename(path.dirname(dir)) === 'Recordings');
  }

  handleHelperFailure(streamId: number, message: string): void {
    if (this.stream?.streamId !== streamId || !this.recorderActive) return;
    this.events.recorderFailed(message);
  }

  private stopCapture(): void {
    this.generation += 1;
    this.recorderActive = false;
    this.pipe?.disconnect();
    this.pipe = null;
    const stream = this.stream;
    this.stream = null;
    if (stream) {
      void this.deps
        .stopSystemAudio(stream.streamId)
        .catch(() => undefined)
        .finally(() => void this.deps.stopStream(stream.streamId).catch(() => undefined));
    }
    this.currentDirectory = this.pausedDirectory === null ? null : this.currentDirectory;
    this.resetMeter();
    this.session.vm.systemAudioLevel = 0;
  }

  private resetMeter(): void {
    this.previousLevel = 0;
    this.meterCounter = 0;
    this.noiseGate.reset();
  }

  private handleSamples(samples: Float32Array): void {
    if (samples.length === 0) return;
    let sumOfSquares = 0;
    for (const sample of samples) sumOfSquares += sample * sample;
    const level = normalizedLevel(sumOfSquares, samples.length);
    const limited = this.previousLevel + Math.min(MAX_LEVEL_JUMP, Math.max(-MAX_LEVEL_JUMP, level - this.previousLevel));
    const smoothed = METER_SMOOTHING * limited + (1 - METER_SMOOTHING) * this.previousLevel;
    this.previousLevel = smoothed;
    this.meterCounter = (this.meterCounter + 1) % METER_UPDATE_DIVIDER;
    if (this.meterCounter === 0) this.session.vm.systemAudioLevel = Math.max(0, Math.min(1, this.noiseGate.filteredLevel(smoothed)));

    const captureEndElapsed = this.events.elapsedSeconds();
    const data = int16Samples(samples);
    for (let offset = 0; offset < data.length; offset += CHUNK_SIZE_BYTES) {
      const chunk = data.subarray(offset, Math.min(data.length, offset + CHUNK_SIZE_BYTES));
      const startElapsed = Math.max(0, captureEndElapsed - (data.length - offset) / BYTES_PER_SECOND);
      this.events.chunk(Buffer.from(chunk), startElapsed);
    }
  }
}
