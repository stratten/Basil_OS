import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { MicrophoneCapture, RecordingOwnerRegistry } from './microphoneCapture';
import { decodeWav, resample, syntheticAudioFixturePath, syntheticMicrophoneDeps } from './syntheticMicrophone';

function wav(samples: number[], options: { sampleRate?: number; channels?: number; float?: boolean } = {}): Buffer {
  const { sampleRate = 16_000, channels = 1, float = true } = options;
  const bytesPerSample = float ? 4 : 2;
  const data = Buffer.alloc(samples.length * bytesPerSample);
  samples.forEach((value, index) => (float ? data.writeFloatLE(value, index * 4) : data.writeInt16LE(Math.round(value * 32_767), index * 2)));
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(float ? 3 : 1, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(sampleRate, 4);
  fmt.writeUInt32LE(sampleRate * channels * bytesPerSample, 8);
  fmt.writeUInt16LE(channels * bytesPerSample, 12);
  fmt.writeUInt16LE(bytesPerSample * 8, 14);
  const chunk = (id: string, body: Buffer) => {
    const header = Buffer.alloc(8);
    header.write(id, 0, 'ascii');
    header.writeUInt32LE(body.length, 4);
    return Buffer.concat([header, body]);
  };
  const body = Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', fmt), chunk('LIST', Buffer.from('odd')), Buffer.alloc(1), chunk('data', data)]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

describe('decodeWav', () => {
  it('decodes float and 16-bit audio, mixing channels to mono and skipping other chunks', () => {
    expect(Array.from(decodeWav(wav([0.5, -0.25])).samples)).toEqual([0.5, -0.25]);
    const stereo = decodeWav(wav([0.5, 0.5, -0.5, 0.5], { channels: 2, float: false }));
    expect(stereo.samples.length).toBe(2);
    expect(stereo.samples[0]).toBeCloseTo(0.5, 3);
    expect(stereo.samples[1]).toBeCloseTo(0, 3);
  });

  it('rejects files it cannot read', () => {
    expect(() => decodeWav(Buffer.from('not audio'))).toThrow('The audio fixture is not a WAV file.');
    const eightBit = wav([0.1]);
    eightBit.writeUInt16LE(8, 34);
    expect(() => decodeWav(eightBit)).toThrow('The audio fixture must be 16-bit integer or 32-bit float PCM.');
  });

  it('resamples to the requested rate', () => {
    expect(Array.from(resample({ sampleRate: 8_000, samples: new Float32Array([0, 1]) }, 16_000))).toEqual([0, 0.5, 1, 1]);
  });
});

describe('syntheticMicrophoneDeps', () => {
  it('finds the fixture only inside a session that has one', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'basil-synthetic-'));
    expect(syntheticAudioFixturePath(null)).toBeNull();
    expect(syntheticAudioFixturePath(root)).toBeNull();
    mkdirSync(path.join(root, 'fixtures', 'audio'), { recursive: true });
    writeFileSync(path.join(root, 'fixtures', 'audio', 'transcription-acceptance.wav'), wav([0]));
    expect(syntheticAudioFixturePath(root)).toBe(path.join(root, 'fixtures', 'audio', 'transcription-acceptance.wav'));
  });

  it('records the fixture through MicrophoneCapture in 1024-frame buffers', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'basil-synthetic-'));
    const fixture = path.join(root, 'fixture.wav');
    writeFileSync(fixture, wav(Array.from({ length: 2_500 }, (_, index) => (index % 2 ? 0.25 : -0.25))));
    const pending: Array<() => void> = [];
    const capture = new MicrophoneCapture(
      syntheticMicrophoneDeps(fixture, (callback) => {
        pending.push(callback);
        return () => undefined;
      }),
      new RecordingOwnerRegistry(),
    );
    const started = capture.start('transcription');
    await new Promise((resolve) => setImmediate(resolve));
    while (pending.length > 0) pending.shift()!();
    await started;
    const recording = capture.stop();
    expect(recording.length).toBe(2_500 * 4);
    expect(recording.readFloatLE(0)).toBeCloseTo(-0.25);
  });
});
