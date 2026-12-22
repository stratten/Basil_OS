import { afterEach, describe, expect, it, vi } from 'vitest';
import { MicrophoneCapture, RecordingOwnerRegistry } from '../nativeHelper/microphoneCapture';
import { TranscriptionSession, type TranscriptionSocket } from './transcriptionSession';

class FakeSocket implements TranscriptionSocket {
  isConnected = true;
  readonly texts: string[] = [];
  readonly messages: Array<Record<string, unknown>> = [];
  readonly binaries: Buffer[] = [];
  private readonly listeners = new Set<(connected: boolean) => void>();
  sendText(text: string) {
    this.texts.push(text);
    return this.isConnected;
  }
  send(message: Record<string, unknown>) {
    this.messages.push(message);
  }
  sendBinary(data: Buffer) {
    this.binaries.push(data);
    return this.isConnected;
  }
  onConnectionChange(listener: (connected: boolean) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  setConnected(connected: boolean) {
    this.isConnected = connected;
    for (const listener of [...this.listeners]) listener(connected);
  }
}

function harness(options: { autoPaste?: boolean; autoCloseOnPaste?: boolean } = {}) {
  let onSamples: ((samples: Float32Array) => void) | null = null;
  const capture = new MicrophoneCapture(
    {
      permissionStatus: () => 'granted',
      requestPermission: async () => true,
      startStream: async () => ({ streamId: 1, socketPath: '/tmp/s', microphoneActive: true }),
      stopStream: async () => {},
      connectPipe: (_path, samples) => {
        onSamples = samples;
        return { disconnect: () => {} };
      },
    },
    new RecordingOwnerRegistry(),
  );
  const socket = new FakeSocket();
  const settings = { autoPaste: options.autoPaste ?? false, autoCloseOnPaste: options.autoCloseOnPaste ?? false };
  const requestClose = vi.fn();
  const recordingChanges: boolean[] = [];
  const session = new TranscriptionSession({
    socket,
    capture,
    frontmostApp: async () => ({ appName: 'Notes', windowTitle: 'Groceries' }),
    cachedSettings: () => settings,
    refreshSettings: async () => settings,
    requestClose,
    setHotkeySuppressed: () => {},
    onRecordingChanged: (recording) => recordingChanges.push(recording),
    onChange: () => {},
    onAudioLevel: () => {},
  });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { session, socket, requestClose, recordingChanges, flush, emit: (values: number[]) => onSamples?.(Float32Array.from(values)) };
}

async function startRecording(h: ReturnType<typeof harness>) {
  const start = h.session.startRecording();
  await h.flush();
  h.emit([0.3, 0.3]);
  await start;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('TranscriptionSession', () => {
  it('initializes by sending init_transcription and becomes ready on the backend event', async () => {
    const h = harness();
    await h.session.initialize(false);
    expect(h.socket.texts).toEqual(['init_transcription']);
    expect(h.session.transcriptionText).toBe('Loading transcription model...');
    expect(h.session.isModelLoading).toBe(true);
    h.session.handleEvent('transcription_model_ready', { event: 'transcription_model_ready', data: null });
    expect(h.session.isModelReady).toBe(true);
    expect(h.session.isModelLoading).toBe(false);
  });

  it('records, then sends context_info followed by the audio as one binary frame', async () => {
    const h = harness();
    await h.session.initialize(false);
    await startRecording(h);
    expect(h.session.lifecycle).toBe('recording');
    expect(h.session.transcriptionText).toBe('Recording in progress...');
    h.session.stopRecording();
    expect(h.session.lifecycle).toBe('processing');
    expect(h.session.transcriptionText).toBe('Processing transcription...');
    await h.flush();
    expect(h.socket.messages[0]).toMatchObject({ type: 'context_info', app_name: 'Notes', window_title: 'Groceries', task_category: '' });
    expect(typeof h.socket.messages[0].chunk_id).toBe('string');
    expect(h.socket.binaries).toHaveLength(1);
    expect(h.socket.binaries[0].byteLength).toBe(8);
    expect(h.recordingChanges).toEqual([true, false]);
  });

  it('shows progress while processing and the text on completion, ignoring flow-context results', async () => {
    const h = harness();
    await h.session.initialize(false);
    await startRecording(h);
    h.session.stopRecording();
    h.session.handleEvent('transcription_progress', { data: { current_time_seconds: 1.25, audio_duration_seconds: 4 } });
    expect(h.session.transcriptionText).toBe('Transcribing with Parakeet: 1.3s / 4.0s');
    h.session.handleEvent('transcription_completed', { data: 'hello world', flowContext: 'assistantSession' });
    expect(h.session.lifecycle).toBe('processing');
    h.session.handleEvent('transcription_completed', { data: 'hello world' });
    expect(h.session.transcriptionText).toBe('hello world');
    expect(h.session.lifecycle).toBe('idle');
  });

  it('auto-closes after completion only when auto-paste and auto-close are both on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const h = harness({ autoPaste: true, autoCloseOnPaste: true });
    h.session.handleEvent('transcription_completed', { data: 'done' });
    await vi.advanceTimersByTimeAsync(300);
    expect(h.requestClose).toHaveBeenCalledTimes(1);
    const off = harness({ autoPaste: false, autoCloseOnPaste: true });
    off.session.handleEvent('transcription_completed', { data: 'done' });
    await vi.advanceTimersByTimeAsync(300);
    expect(off.requestClose).not.toHaveBeenCalled();
  });

  it('cancels a recording without sending audio', async () => {
    const h = harness();
    await h.session.initialize(false);
    await startRecording(h);
    await h.session.cancelRecording();
    expect(h.session.transcriptionText).toBe('Recording canceled');
    expect(h.session.lifecycle).toBe('idle');
    await h.flush();
    expect(h.socket.binaries).toHaveLength(0);
  });

  it('fails startup after five seconds when no audio arrives', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const h = harness();
    await h.session.initialize(false);
    const start = h.session.startRecording();
    await vi.advanceTimersByTimeAsync(5_000);
    await start;
    expect(h.session.error).toBe('Microphone recording did not start in time.');
    expect(h.session.lifecycle).toBe('failed');
  });

  it('sends an active recording when the widget hides, as hide() stops rather than cancels', async () => {
    const h = harness();
    await h.session.initialize(false);
    await startRecording(h);
    h.session.dispose();
    await h.flush();
    expect(h.socket.binaries).toHaveLength(1);
    h.session.handleEvent('transcription_completed', { data: 'late' });
    expect(h.session.transcriptionText).toBe('Initializing transcription service...');
  });

  it('turns a dropped connection into the matching error for each phase', async () => {
    const h = harness();
    await h.session.initialize(false);
    await startRecording(h);
    h.socket.setConnected(false);
    expect(h.session.error).toBe('Connection lost before transcription could be sent.');
    expect(h.session.transcriptionText).toBe('Disconnected from server...');
    expect(h.session.lifecycle).toBe('failed');
  });

  it('refuses to start while disconnected and prefixes backend failures with Error:', async () => {
    const h = harness();
    h.socket.isConnected = false;
    await h.session.startRecording();
    expect(h.session.error).toBe('Cannot start recording - waiting for connection');
    h.session.handleEvent('transcription_failed', { data: 'Model crashed' });
    expect(h.session.error).toBe('Error: Model crashed');
    expect(h.session.lifecycle).toBe('failed');
  });

  it('clears to the status for the current phase', async () => {
    const h = harness();
    await h.session.initialize(false);
    h.session.error = 'Something';
    h.session.clearTranscription();
    expect(h.session.transcriptionText).toBe('Ready to record');
    expect(h.session.error).toBeNull();
  });
});
