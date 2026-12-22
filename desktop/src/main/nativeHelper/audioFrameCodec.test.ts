import { describe, expect, it } from 'vitest';
import { decodeAudioFrame, encodeAudioFrame } from './audioFrameCodec';
import { AudioFrameStreamParser } from './audioPipeBridge';

describe('audioFrameCodec BSLA binary framing (AC-2.1)', () => {
  it('round-trips a 24-byte header + Float32 PCM payload', () => {
    const samples = new Float32Array([0.0, 0.25, -0.5, 0.75]);
    const buf = encodeAudioFrame({
      streamId: 7,
      track: 1,
      sampleRateHz: 16000,
      channels: 1,
      captureTimestampUs: 123456789n,
      samples,
    });
    expect(buf.byteLength).toBe(24 + samples.byteLength);

    const decoded = decodeAudioFrame(buf);
    expect(decoded.streamId).toBe(7);
    expect(decoded.track).toBe(1);
    expect(decoded.sampleRateHz).toBe(16000);
    expect(decoded.channels).toBe(1);
    expect(decoded.captureTimestampUs).toBe(123456789n);
    expect(Array.from(decoded.samples)).toEqual([0, 0.25, -0.5, 0.75]);
  });

  it('parses fragmented and coalesced BSLA chunks across arbitrary pipe boundaries', () => {
    const f1 = encodeAudioFrame({
      streamId: 1,
      track: 0,
      sampleRateHz: 16000,
      channels: 1,
      captureTimestampUs: 10n,
      samples: new Float32Array([0.1, 0.2]),
    });
    const f2 = encodeAudioFrame({
      streamId: 1,
      track: 1,
      sampleRateHz: 16000,
      channels: 1,
      captureTimestampUs: 20n,
      samples: new Float32Array([-0.3, 0.4]),
    });
    const combined = Buffer.concat([f1, f2]);
    const parser = new AudioFrameStreamParser();
    const out = [
      ...parser.push(combined.subarray(0, 10)),
      ...parser.push(combined.subarray(10, 35)),
      ...parser.push(combined.subarray(35)),
    ];
    expect(out).toHaveLength(2);
    expect(out[0].track).toBe(0);
    expect(out[1].track).toBe(1);
  });

  it('rejects malformed magic or truncated buffers', () => {
    expect(() => decodeAudioFrame(Buffer.from('NOPE'))).toThrow();
    const bad = Buffer.alloc(32);
    bad.write('XXXX', 0, 'ascii');
    expect(() => decodeAudioFrame(bad)).toThrow();
  });
});
