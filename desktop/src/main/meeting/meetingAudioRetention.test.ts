import { describe, expect, it } from 'vitest';
import { acknowledgedBytes, AUDIO_BYTES_PER_SECOND, OutboundAudioRetention } from './meetingAudioRetention';

const STALLED_AFTER_SECONDS = 30;
const STARVED_AFTER_SECONDS = 10;

/** The harness of Swift's `OutboundAudioRetentionTests`, whose vectors these are. */
class Harness {
  now = 0;
  sent: Array<{ startElapsed: number; byteCount: number; marker: number }> = [];
  timings: number[] = [];
  gateOpen = false;
  allowSending = true;
  readonly retention = new OutboundAudioRetention(10_000, () => this.now);

  chunk(marker: number, at: number, bytes = 100): void {
    this.retention.submit(Buffer.alloc(bytes, marker), at, () => this.allowSending, (chunk) => this.record(chunk));
  }

  connect(currentElapsed = 0) {
    this.sent = [];
    return this.retention.replay(currentElapsed, (offset) => this.timings.push(offset), (chunk) => this.record(chunk), () => {
      this.gateOpen = true;
    });
  }

  markers(): number[] {
    return this.sent.map((entry) => entry.marker);
  }

  private record(chunk: { startElapsed: number; data: Buffer }): void {
    this.sent.push({ startElapsed: chunk.startElapsed, byteCount: chunk.data.length, marker: chunk.data[0]! });
  }
}

describe('OutboundAudioRetention', () => {
  it('sends nothing before the first connection', () => {
    const h = new Harness();
    h.chunk(1, 0);
    h.chunk(2, 0.1);
    expect(h.sent).toEqual([]);
    expect(h.retention.retainedByteCount).toBe(200);
  });

  it('replays audio captured while connecting, then goes live', () => {
    const h = new Harness();
    h.chunk(1, 0);
    h.chunk(2, 0.1);
    const result = h.connect(0.2);
    expect(h.timings).toEqual([0]);
    expect(h.markers()).toEqual([1, 2]);
    expect(result.replayedChunks).toBe(2);
    expect(h.gateOpen).toBe(true);
    h.chunk(3, 0.2);
    expect(h.markers()).toEqual([1, 2, 3]);
  });

  it('anchors timing at the current time when nothing is retained', () => {
    const h = new Harness();
    h.connect(4.5);
    expect(h.timings).toEqual([4.5]);
    h.chunk(1, 4.5);
    expect(h.markers()).toEqual([1]);
  });

  it('drops only whole acknowledged chunks and clamps to what was sent', () => {
    const h = new Harness();
    h.connect();
    h.chunk(1, 0);
    h.chunk(2, 0.1);
    h.chunk(3, 0.2);
    h.retention.acknowledge(150);
    expect(h.retention.retainedByteCount).toBe(200);
    h.retention.acknowledge(300);
    expect(h.retention.retainedByteCount).toBe(0);
    h.chunk(4, 0.3);
    h.retention.acknowledge(9_999);
    expect(h.retention.retainedByteCount).toBe(0);
    h.allowSending = false;
    h.chunk(5, 0.4);
    h.retention.acknowledge(9_999);
    expect(h.retention.retainedByteCount).toBe(100);
  });

  it('replays only unconfirmed audio in order after a reconnect, counting acknowledgments from the new socket', () => {
    const h = new Harness();
    h.connect();
    h.chunk(1, 0);
    h.chunk(2, 0.1);
    h.retention.acknowledge(100);
    h.chunk(3, 0.2);
    h.chunk(4, 0.3);
    const result = h.connect(0.4);
    expect(h.timings[h.timings.length - 1]).toBe(0.1);
    expect(h.markers()).toEqual([2, 3, 4]);
    expect(h.sent.map((entry) => entry.startElapsed)).toEqual([0.1, 0.2, 0.3]);
    expect(result.replayedBytes).toBe(300);
    h.retention.acknowledge(100);
    expect(h.retention.retainedByteCount).toBe(200);
    h.retention.acknowledge(300);
    expect(h.retention.retainedByteCount).toBe(0);
  });

  it('keeps live sending off after a blocked chunk and replays without a gap', () => {
    const h = new Harness();
    h.connect();
    h.chunk(1, 0);
    h.retention.acknowledge(100);
    h.allowSending = false;
    h.chunk(2, 0.1);
    h.allowSending = true;
    h.chunk(3, 0.2);
    expect(h.markers()).toEqual([1]);
    expect(h.retention.isSendingLive).toBe(false);
    h.connect();
    expect(h.markers()).toEqual([2, 3]);
  });

  it('drops the oldest audio past the limit and counts it', () => {
    const h = new Harness();
    h.connect();
    h.retention.acknowledge(0);
    h.allowSending = false;
    for (let index = 0; index < 120; index += 1) h.chunk((index % 250) + 1, index * 0.1);
    expect(h.retention.retainedByteCount).toBe(10_000);
    h.allowSending = true;
    const result = h.connect();
    expect(result.discardedBytes).toBe(2_000);
    expect(h.sent[0]?.startElapsed).toBeCloseTo(2.0, 4);
  });

  it('never replays from a backend that never confirmed, and keeps only a short window for it', () => {
    const h = new Harness();
    h.connect();
    h.chunk(1, 0);
    h.chunk(2, 0.1);
    const result = h.connect(0.2);
    expect(result.droppedUnconfirmedAudio).toBe(true);
    expect(h.sent).toEqual([]);
    expect(h.timings[h.timings.length - 1]).toBe(0.2);
    expect(h.retention.retainedByteCount).toBe(0);

    const retention = new OutboundAudioRetention(undefined, () => 0);
    retention.replay(0, () => {}, () => {}, () => {});
    const chunk = Buffer.alloc(3_200, 1);
    for (let index = 0; index < 1_000; index += 1) retention.submit(chunk, index * 0.1, () => true, () => {});
    expect(retention.retainedByteCount).toBe(10 * AUDIO_BYTES_PER_SECOND);
  });

  it('reports a stall only after a confirmation and then silence, and progress resets the clock', () => {
    const h = new Harness();
    h.connect();
    h.chunk(1, 0);
    expect(h.retention.isStalled(1_000)).toBe(false);
    h.now = 1;
    h.retention.acknowledge(100);
    h.chunk(2, 0.1);
    h.now = 1 + STALLED_AFTER_SECONDS - 1;
    expect(h.retention.isStalled()).toBe(false);
    h.now = 1 + STALLED_AFTER_SECONDS + 1;
    expect(h.retention.isStalled()).toBe(true);
    h.retention.acknowledge(200);
    h.now = 500;
    expect(h.retention.isStalled()).toBe(false);
  });

  it('gives the backend a fresh stall window after a pause', () => {
    const h = new Harness();
    h.connect();
    h.chunk(1, 0);
    h.retention.acknowledge(100);
    h.chunk(2, 0.1);
    h.now = 200;
    expect(h.retention.isStalled()).toBe(true);
    h.retention.restartStallClock();
    expect(h.retention.isStalled()).toBe(false);
    h.now = 200 + STALLED_AFTER_SECONDS + 1;
    expect(h.retention.isStalled()).toBe(true);
  });

  it('reports starvation after the grace period and a replay ends it', () => {
    const h = new Harness();
    h.connect();
    h.chunk(1, 0);
    h.retention.acknowledge(100);
    expect(h.retention.isStarved(1_000)).toBe(false);
    h.allowSending = false;
    h.chunk(2, 0.1);
    h.allowSending = true;
    h.chunk(3, 0.2);
    h.now = STARVED_AFTER_SECONDS - 1;
    expect(h.retention.isStarved()).toBe(false);
    h.now = STARVED_AFTER_SECONDS + 1;
    expect(h.retention.isStarved()).toBe(true);
    h.connect();
    expect(h.markers()).toEqual([2, 3]);
    expect(h.retention.isStarved()).toBe(false);
    h.chunk(4, 0.3);
    expect(h.markers()).toEqual([2, 3, 4]);
  });

  it('forgets everything on reset and ignores empty chunks', () => {
    const h = new Harness();
    h.chunk(1, 0);
    expect(h.retention.isStarved(STARVED_AFTER_SECONDS + 1)).toBe(true);
    h.connect();
    h.retention.reset();
    expect(h.retention.retainedByteCount).toBe(0);
    expect(h.retention.isSendingLive).toBe(false);
    expect(h.retention.isStarved(1_000)).toBe(false);
    h.chunk(2, 5);
    const result = h.connect(6);
    expect(result.droppedUnconfirmedAudio).toBe(false);
    expect(h.markers()).toEqual([2]);
    h.retention.submit(Buffer.alloc(0), 0, () => true, () => {
      throw new Error('An empty chunk must not be sent');
    });
  });
});

describe('acknowledgedBytes', () => {
  it('reads only real audio acknowledgments', () => {
    expect(acknowledgedBytes('{"type": "audio_ack", "bytes_received": 6400}')).toBe(6_400);
    expect(acknowledgedBytes('{"bytes_received":0,"type":"audio_ack"}')).toBe(0);
    expect(acknowledgedBytes('{"type": "audio_ack"}')).toBeNull();
    expect(acknowledgedBytes('{"type": "audio_ack", "bytes_received": -5}')).toBeNull();
    expect(acknowledgedBytes('{"type": "transcript", "text": "audio_ack"}')).toBeNull();
    expect(acknowledgedBytes('{"lines": [], "note": "\\"audio_ack\\""}')).toBeNull();
    expect(acknowledgedBytes('not json audio_ack')).toBeNull();
  });
});
