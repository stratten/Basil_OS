/** 16 kHz mono Int16. */
export const AUDIO_BYTES_PER_SECOND = 32_000;
const DEFAULT_MAX_BYTES = 20 * 60 * AUDIO_BYTES_PER_SECOND;
const MAX_BYTES_WITHOUT_CONFIRMATION = 10 * AUDIO_BYTES_PER_SECOND;
const STALLED_AFTER_SECONDS = 30;
const STARVED_AFTER_SECONDS = 10;

export interface RetainedChunk {
  /** Where the chunk begins on the recording clock, in seconds. */
  startElapsed: number;
  data: Buffer;
  absoluteStart: number;
}

export interface ReplayResult {
  replayedChunks: number;
  replayedBytes: number;
  discardedBytes: number;
  droppedUnconfirmedAudio: boolean;
}

const chunkEnd = (chunk: RetainedChunk) => chunk.absoluteStart + chunk.data.length;

/** Reads the byte count out of a backend acknowledgment message, or returns null for any other message. */
export function acknowledgedBytes(text: string): number | null {
  if (!text.includes('"audio_ack"')) return null;
  try {
    const object = JSON.parse(text) as Record<string, unknown>;
    if (object?.type !== 'audio_ack' || typeof object.bytes_received !== 'number' || object.bytes_received < 0) return null;
    return Math.floor(object.bytes_received);
  } catch {
    return null;
  }
}

/**
 * Port of `OutboundAudioRetention`: audio captured but not yet confirmed as recorded by the backend, kept so a replacement socket can replay it in order before live audio resumes. Live sending is allowed only after `replay`, which keeps the sent audio contiguous.
 */
export class OutboundAudioRetention {
  private chunks: RetainedChunk[] = [];
  private retainedBytes = 0;
  private totalAppended = 0;
  private connectionBase = 0;
  private sentThrough = 0;
  private isLive = false;
  private hasHadConnection = false;
  private confirmationSeen = false;
  private awaitingSince: number | null = null;
  private heldBackSince: number | null = null;
  private discardedBytes = 0;

  constructor(
    private readonly maxBytes = DEFAULT_MAX_BYTES,
    private readonly uptime: () => number = () => performance.now() / 1000,
  ) {}

  submit(data: Buffer, startElapsed: number, canSend: () => boolean, send: (chunk: RetainedChunk) => void): void {
    if (data.length === 0) return;
    const chunk: RetainedChunk = { startElapsed, data, absoluteStart: this.totalAppended };
    this.chunks.push(chunk);
    this.retainedBytes += data.length;
    this.totalAppended += data.length;
    this.evictIfOverLimit();
    if (this.isLive && canSend()) {
      send(chunk);
      this.sentThrough = chunkEnd(chunk);
      if (this.awaitingSince === null) this.awaitingSince = this.uptime();
    } else {
      this.isLive = false;
      this.awaitingSince = null;
      if (this.heldBackSince === null) this.heldBackSince = this.uptime();
    }
  }

  replay(currentElapsed: number, timing: (offset: number) => void, send: (chunk: RetainedChunk) => void, goLive: () => void): ReplayResult {
    let droppedUnconfirmed = false;
    if (this.hasHadConnection && !this.confirmationSeen && this.chunks.length > 0) {
      this.chunks = [];
      this.retainedBytes = 0;
      droppedUnconfirmed = true;
    }
    const base = this.chunks[0]?.absoluteStart ?? this.totalAppended;
    this.connectionBase = base;
    this.sentThrough = base;
    this.confirmationSeen = false;
    this.hasHadConnection = true;
    timing(this.chunks[0]?.startElapsed ?? currentElapsed);
    let replayedBytes = 0;
    for (const chunk of this.chunks) {
      send(chunk);
      this.sentThrough = chunkEnd(chunk);
      replayedBytes += chunk.data.length;
    }
    this.isLive = true;
    this.heldBackSince = null;
    this.awaitingSince = this.chunks.length === 0 ? null : this.uptime();
    goLive();
    return { replayedChunks: this.chunks.length, replayedBytes, discardedBytes: this.discardedBytes, droppedUnconfirmedAudio: droppedUnconfirmed };
  }

  acknowledge(connectionBytes: number): void {
    this.confirmationSeen = true;
    const covered = Math.min(this.connectionBase + connectionBytes, this.sentThrough);
    let removeCount = 0;
    let removedBytes = 0;
    for (const chunk of this.chunks) {
      if (chunkEnd(chunk) > covered) break;
      removeCount += 1;
      removedBytes += chunk.data.length;
    }
    if (removeCount > 0) {
      this.chunks.splice(0, removeCount);
      this.retainedBytes -= removedBytes;
    }
    const hasSentUnconfirmed = this.chunks.length > 0 && this.chunks[0].absoluteStart < this.sentThrough;
    this.awaitingSince = hasSentUnconfirmed ? this.uptime() : null;
  }

  isStalled(now = this.uptime()): boolean {
    if (!this.isLive || !this.confirmationSeen || this.awaitingSince === null) return false;
    return now - this.awaitingSince > STALLED_AFTER_SECONDS;
  }

  isStarved(now = this.uptime()): boolean {
    if (this.isLive || this.heldBackSince === null) return false;
    return now - this.heldBackSince > STARVED_AFTER_SECONDS;
  }

  restartStallClock(): void {
    if (this.awaitingSince !== null) this.awaitingSince = this.uptime();
  }

  /** Stops live sending without forgetting anything, so the next replay sends everything held back. */
  suspend(): void {
    this.isLive = false;
    this.awaitingSince = null;
  }

  reset(): void {
    this.chunks = [];
    this.retainedBytes = 0;
    this.totalAppended = 0;
    this.connectionBase = 0;
    this.sentThrough = 0;
    this.isLive = false;
    this.hasHadConnection = false;
    this.confirmationSeen = false;
    this.awaitingSince = null;
    this.heldBackSince = null;
    this.discardedBytes = 0;
  }

  get retainedByteCount(): number {
    return this.retainedBytes;
  }

  get isSendingLive(): boolean {
    return this.isLive;
  }

  private evictIfOverLimit(): void {
    const limit = this.confirmationSeen || !this.hasHadConnection ? this.maxBytes : Math.min(this.maxBytes, MAX_BYTES_WITHOUT_CONFIRMATION);
    if (this.retainedBytes <= limit) return;
    let removeCount = 0;
    let removedBytes = 0;
    for (const chunk of this.chunks) {
      if (this.retainedBytes - removedBytes <= limit) break;
      removeCount += 1;
      removedBytes += chunk.data.length;
    }
    if (removeCount === 0) return;
    this.chunks.splice(0, removeCount);
    this.retainedBytes -= removedBytes;
    this.discardedBytes += removedBytes;
  }
}
