import { describe, expect, it, vi } from 'vitest';
import {
  MICROPHONE_PERMISSION_MESSAGE,
  MicrophoneCapture,
  MicrophoneStartupCanceledError,
  normalizedAudioLevel,
  RecordingOwnerRegistry,
  type MicrophoneCaptureDeps,
  type MicrophonePermission,
} from './microphoneCapture';

function fakeDeps(permission: MicrophonePermission = 'granted') {
  let onSamples: ((samples: Float32Array) => void) | null = null;
  let onError: ((error: Error) => void) | null = null;
  const disconnect = vi.fn();
  const deps: MicrophoneCaptureDeps = {
    permissionStatus: () => permission,
    requestPermission: vi.fn(async () => false),
    startStream: vi.fn(async () => ({ streamId: 4, socketPath: '/tmp/audio.sock', microphoneActive: true })),
    stopStream: vi.fn(async () => {}),
    connectPipe: (_path, samples, error) => {
      onSamples = samples;
      onError = error;
      return { disconnect };
    },
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    deps,
    disconnect,
    flush,
    emit: (values: number[]) => onSamples?.(Float32Array.from(values)),
    fail: (message: string) => onError?.(new Error(message)),
  };
}

describe('normalizedAudioLevel', () => {
  it('maps -50 dB to 0 and full scale to 1', () => {
    expect(normalizedAudioLevel(new Float32Array([0, 0]))).toBe(0);
    expect(normalizedAudioLevel(new Float32Array([1, -1]))).toBe(1);
    expect(normalizedAudioLevel(new Float32Array([0.1, -0.1]))).toBeCloseTo(0.6, 5);
    expect(normalizedAudioLevel(new Float32Array())).toBe(0);
  });
});

describe('MicrophoneCapture', () => {
  it('resolves start only after the first buffer and returns every sample as float32 on stop', async () => {
    const fake = fakeDeps();
    const capture = new MicrophoneCapture(fake.deps, new RecordingOwnerRegistry());
    let started = false;
    const start = capture.start('transcription').then(() => {
      started = true;
    });
    await fake.flush();
    expect(started).toBe(false);
    fake.emit([0.5, -0.25]);
    await start;
    fake.emit([0.125]);
    expect(capture.hasCapturedAudio).toBe(true);
    const audio = capture.stop();
    expect([audio.readFloatLE(0), audio.readFloatLE(4), audio.readFloatLE(8)]).toEqual([0.5, -0.25, 0.125]);
    expect(fake.disconnect).toHaveBeenCalled();
    expect(fake.deps.stopStream).toHaveBeenCalledWith(4);
  });

  it('refuses a second owner while one recording is reserved, then frees it', async () => {
    const registry = new RecordingOwnerRegistry();
    const first = fakeDeps();
    const second = fakeDeps();
    const transcription = new MicrophoneCapture(first.deps, registry);
    const dill = new MicrophoneCapture(second.deps, registry);
    const start = transcription.start('transcription');
    await expect(dill.start('assistantSession')).rejects.toThrow('Microphone is already in use by transcription.');
    first.emit([0.1]);
    await start;
    transcription.stop();
    expect(registry.activeOwners()).toEqual([]);
  });

  it('reports a denied permission with the System Settings wording and asks when undetermined', async () => {
    const denied = fakeDeps('denied');
    await expect(new MicrophoneCapture(denied.deps, new RecordingOwnerRegistry()).start('transcription')).rejects.toThrow(MICROPHONE_PERMISSION_MESSAGE);
    const undetermined = fakeDeps('not-determined');
    await expect(new MicrophoneCapture(undetermined.deps, new RecordingOwnerRegistry()).start('transcription')).rejects.toThrow(MICROPHONE_PERMISSION_MESSAGE);
    expect(undetermined.deps.requestPermission).toHaveBeenCalled();
  });

  it('cancels a pending startup and releases the stream', async () => {
    const fake = fakeDeps();
    const registry = new RecordingOwnerRegistry();
    const capture = new MicrophoneCapture(fake.deps, registry);
    const start = capture.start('transcription');
    await fake.flush();
    capture.cancelStartup();
    await expect(start).rejects.toBeInstanceOf(MicrophoneStartupCanceledError);
    expect(registry.activeOwners()).toEqual([]);
    expect(fake.deps.stopStream).toHaveBeenCalledWith(4);
  });

  it('reports an interruption when the stream closes mid-recording', async () => {
    const fake = fakeDeps();
    const capture = new MicrophoneCapture(fake.deps, new RecordingOwnerRegistry());
    const interrupted = vi.fn();
    capture.onInterrupted(interrupted);
    const start = capture.start('transcription');
    await fake.flush();
    fake.emit([0.2]);
    await start;
    fake.fail('The audio stream closed.');
    expect(interrupted).toHaveBeenCalledWith('Microphone recording was interrupted.');
    expect(capture.isRecording).toBe(false);
  });

  it('fails startup when the helper could not open the microphone', async () => {
    const fake = fakeDeps();
    fake.deps.startStream = vi.fn(async () => ({ streamId: 9, socketPath: '/tmp/x', microphoneActive: false }));
    await expect(new MicrophoneCapture(fake.deps, new RecordingOwnerRegistry()).start('transcription')).rejects.toThrow('The microphone could not be started.');
  });
});
