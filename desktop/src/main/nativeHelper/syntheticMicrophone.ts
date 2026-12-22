import fs from 'node:fs';
import path from 'node:path';
import type { MicrophoneCaptureDeps, MicrophonePipe } from './microphoneCapture';

export const SYNTHETIC_AUDIO_FIXTURE = path.join('fixtures', 'audio', 'transcription-acceptance.wav');
const FRAMES_PER_BUFFER = 1024;

/** A decoded WAV file as mono float samples. */
export interface DecodedAudio {
  sampleRate: number;
  samples: Float32Array;
}

/** Reads a PCM WAV file of 16-bit integers or 32-bit floats, mixing every channel down to mono. */
export function decodeWav(data: Buffer): DecodedAudio {
  if (data.length < 12 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') throw new Error('The audio fixture is not a WAV file.');
  let format: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number } | null = null;
  let offset = 12;
  while (offset + 8 <= data.length) {
    const chunkId = data.toString('ascii', offset, offset + 4);
    const chunkSize = data.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (chunkId === 'fmt ') {
      const rawFormat = data.readUInt16LE(body);
      // WAVE_FORMAT_EXTENSIBLE carries the real format in its subformat GUID.
      const audioFormat = rawFormat === 0xfffe && chunkSize >= 26 ? data.readUInt16LE(body + 24) : rawFormat;
      format = { audioFormat, channels: data.readUInt16LE(body + 2), sampleRate: data.readUInt32LE(body + 4), bitsPerSample: data.readUInt16LE(body + 14) };
    } else if (chunkId === 'data') {
      if (!format) throw new Error('The audio fixture has no format chunk.');
      return { sampleRate: format.sampleRate, samples: decodeSamples(data.subarray(body, Math.min(body + chunkSize, data.length)), format) };
    }
    offset = body + chunkSize + (chunkSize % 2);
  }
  throw new Error('The audio fixture has no audio data.');
}

function decodeSamples(bytes: Buffer, format: { audioFormat: number; channels: number; bitsPerSample: number }): Float32Array {
  const isFloat = format.audioFormat === 3 && format.bitsPerSample === 32;
  const isInt16 = format.audioFormat === 1 && format.bitsPerSample === 16;
  if ((!isFloat && !isInt16) || format.channels < 1) throw new Error('The audio fixture must be 16-bit integer or 32-bit float PCM.');
  const bytesPerSample = format.bitsPerSample / 8;
  const frameCount = Math.floor(bytes.length / (bytesPerSample * format.channels));
  const samples = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < format.channels; channel += 1) {
      const at = (frame * format.channels + channel) * bytesPerSample;
      sum += isFloat ? bytes.readFloatLE(at) : bytes.readInt16LE(at) / 32_768;
    }
    samples[frame] = sum / format.channels;
  }
  return samples;
}

/** Linear resampling to the rate the recording asked for. */
export function resample(audio: DecodedAudio, targetRate: number): Float32Array {
  if (audio.sampleRate === targetRate || audio.samples.length === 0) return audio.samples;
  const length = Math.max(1, Math.round((audio.samples.length * targetRate) / audio.sampleRate));
  const output = new Float32Array(length);
  const step = audio.sampleRate / targetRate;
  for (let index = 0; index < length; index += 1) {
    const position = index * step;
    const lower = Math.min(Math.floor(position), audio.samples.length - 1);
    const upper = Math.min(lower + 1, audio.samples.length - 1);
    output[index] = audio.samples[lower]! + (audio.samples[upper]! - audio.samples[lower]!) * (position - lower);
  }
  return output;
}

/** `ValidationSyntheticAudioCaptureSource.configuredForCurrentRuntime`: the session's fixture, when a validation session has one. */
export function syntheticAudioFixturePath(sessionRoot: string | null): string | null {
  if (!sessionRoot) return null;
  const fixture = path.join(sessionRoot, SYNTHETIC_AUDIO_FIXTURE);
  return fs.existsSync(fixture) ? fixture : null;
}

/** Port of `ValidationSyntheticAudioCaptureSource`: every recording replays the session's fixture in real time, 1024 frames at a time, instead of opening the microphone. */
export function syntheticMicrophoneDeps(fixturePath: string, schedule: (callback: () => void, delayMs: number) => () => void = defaultSchedule): MicrophoneCaptureDeps {
  const rates = new Map<number, number>();
  let nextStreamId = 1;
  return {
    permissionStatus: () => 'granted',
    requestPermission: async () => true,
    startStream: async (sampleRateHz) => {
      const streamId = nextStreamId++;
      rates.set(streamId, sampleRateHz);
      return { streamId, socketPath: `synthetic:${streamId}`, microphoneActive: true };
    },
    stopStream: async (streamId) => {
      rates.delete(streamId);
    },
    connectPipe: (socketPath, onSamples, onError): MicrophonePipe => {
      const sampleRate = rates.get(Number(socketPath.slice('synthetic:'.length))) ?? 16_000;
      let samples: Float32Array;
      try {
        samples = resample(decodeWav(fs.readFileSync(fixturePath)), sampleRate);
      } catch (error) {
        queueMicrotask(() => onError(error instanceof Error ? error : new Error(String(error))));
        return { disconnect: () => undefined };
      }
      let position = 0;
      let cancel: (() => void) | null = null;
      const next = () => {
        if (position >= samples.length) return;
        const buffer = samples.slice(position, position + FRAMES_PER_BUFFER);
        position += buffer.length;
        onSamples(buffer);
        cancel = schedule(next, (buffer.length / sampleRate) * 1000);
      };
      cancel = schedule(next, 0);
      return {
        disconnect: () => {
          position = samples.length;
          cancel?.();
        },
      };
    },
  };
}

function defaultSchedule(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
}
