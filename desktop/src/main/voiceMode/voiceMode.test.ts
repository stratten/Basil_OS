import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceEngineError, VoiceModeCoordinator, voiceModeFailureText, type VoiceAudioEngineHandlers, type VoiceAudioEngineLike, type VoiceModeCoordinatorDeps } from './voiceModeCoordinator';
import { decodeVoiceServerEvent, encodeVoiceClientMessage, parseServerAudioFrame, VoiceModeSession, type VoiceSocketLike } from './voiceModeSession';

class FakeSocket implements VoiceSocketLike {
  readyState = 0;
  bufferedAmount = 0;
  binaryType = 'blob';
  sent: Array<string | Uint8Array> = [];
  closedWith: number | undefined;
  private listeners: Record<string, Array<(event: never) => void>> = {};
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {}
  send(data: string | Uint8Array) {
    this.sent.push(data);
  }
  close(code?: number) {
    this.closedWith = code;
  }
  addEventListener(type: string, listener: (event: never) => void) {
    (this.listeners[type] ??= []).push(listener);
  }
  fire(type: string, event: unknown = {}) {
    for (const listener of this.listeners[type] ?? []) listener(event as never);
  }
  open() {
    this.readyState = 1;
    this.fire('open');
  }
  text(): Array<Record<string, unknown>> {
    return this.sent.filter((item): item is string => typeof item === 'string').map((item) => JSON.parse(item) as Record<string, unknown>);
  }
}

describe('Voice Mode protocol', () => {
  it('decodes server events and rejects malformed ones', () => {
    expect(decodeVoiceServerEvent('{"type":"ready"}')).toEqual({ type: 'ready', mode: 'session', entryMode: 'wake_word', voice: '' });
    expect(decodeVoiceServerEvent('{"type":"speech_end","speech_id":7}')).toEqual({ type: 'speechEnd', id: 7 });
    expect(decodeVoiceServerEvent('{"type":"speech_end","speech_id":-1}')).toBeNull();
    expect(decodeVoiceServerEvent('{"type":"state","state":"bogus"}')).toBeNull();
    expect(decodeVoiceServerEvent('{"type":"enrollment_progress","seconds":4.5,"segments":2}')).toEqual({ type: 'enrollmentProgress', progress: { seconds: 4.5, segments: 2, targetSeconds: 20, prompt: '' } });
    expect(decodeVoiceServerEvent('{"type":"error"}')).toEqual({ type: 'error', code: 'unknown', message: 'Voice Mode reported an error.' });
    expect(decodeVoiceServerEvent('not json')).toBeNull();
    expect(decodeVoiceServerEvent('[]')).toBeNull();
    expect(decodeVoiceServerEvent('{"type":"unknown"}')).toBeNull();
  });

  it('encodes client messages with sorted keys and parses server audio frames', () => {
    expect(encodeVoiceClientMessage({ type: 'hello', route: 'speaker' })).toBe('{"output_route":"speaker","protocol":1,"type":"hello"}');
    expect(encodeVoiceClientMessage({ type: 'playbackIdle', id: 3 })).toBe('{"speech_id":3,"type":"playback_idle"}');
    expect(parseServerAudioFrame(new Uint8Array([2, 0x01, 0x00, 0x00, 0x80, 0x10, 0x20]))).toEqual({ speechId: 0x80000001, pcm: new Uint8Array([0x10, 0x20]) });
    expect(parseServerAudioFrame(new Uint8Array([2, 1, 0, 0, 0, 1]))).toBeNull();
    expect(parseServerAudioFrame(new Uint8Array([1, 1, 0, 0, 0, 1, 2]))).toBeNull();
  });

  it('queues the hello until the socket opens, gates audio on ready and backpressure, and reports a close once', () => {
    let socket: FakeSocket | null = null;
    const session = new VoiceModeSession('enrollment', (url, protocols) => (socket = new FakeSocket(url, protocols)));
    const closes: number[] = [];
    session.onClose = (code) => closes.push(code);
    session.connect(8000, 'tok', 'headphones');
    const live = socket as unknown as FakeSocket;
    expect(live.url).toBe('ws://127.0.0.1:8000/voice-mode/ws?client=native&mode=enrollment');
    expect(live.protocols).toEqual(['basil.v1', 'basil.token.tok']);
    expect(live.sent).toHaveLength(0);
    live.open();
    expect(live.text()[0]).toMatchObject({ type: 'hello', output_route: 'headphones' });
    session.sendAudio(new Uint8Array([1, 0, 0]));
    expect(live.sent).toHaveLength(1);
    session.setAudioEnabled(true);
    session.sendAudio(new Uint8Array([1, 0, 0]));
    live.bufferedAmount = 10_000_000;
    session.sendAudio(new Uint8Array([1, 0, 0]));
    expect(live.sent).toHaveLength(2);
    live.fire('close', { code: 4409, reason: '' });
    live.fire('close', { code: 1000, reason: '' });
    expect(closes).toEqual([4409]);
    expect(session.closeReported).toBe(true);
  });
});

class FakeEngine implements VoiceAudioEngineLike {
  isRunning = false;
  handlers: VoiceAudioEngineHandlers | null = null;
  level: ((level: number) => void) | null = null;
  startError: Error | null = null;
  starts = 0;
  stops = 0;
  async start() {
    this.starts += 1;
    if (this.startError) throw this.startError;
    this.isRunning = true;
  }
  async stop() {
    this.stops += 1;
    this.isRunning = false;
    return [9];
  }
  enqueuePlayback = vi.fn();
  speechEnded = vi.fn();
  stopPlayback = vi.fn();
  setHandlers(handlers: VoiceAudioEngineHandlers | null) {
    this.handlers = handlers;
  }
  setLevelHandler(handler: (level: number) => void) {
    this.level = handler;
  }
}

function makeCoordinator(overrides: Partial<VoiceModeCoordinatorDeps> = {}) {
  const engine = new FakeEngine();
  const sockets: FakeSocket[] = [];
  let meeting = false;
  const updateSettings = vi.fn(async () => ({}));
  const coordinator = new VoiceModeCoordinator({
    engine,
    createSocket: (url, protocols) => {
      const socket = new FakeSocket(url, protocols);
      sockets.push(socket);
      return socket;
    },
    getPort: () => 8000,
    getHostToken: () => 'tok',
    getStatus: async () => ({ pack: { state: 'installed' }, settings: { enabled: true }, session_active: false }),
    updateSettings,
    detectOutputRoute: async () => 'speaker',
    getRouteOverride: () => 'automatic',
    isMeetingRecording: () => meeting,
    microphonePermission: () => 'granted',
    waitUntilBackendAvailable: async () => true,
    playEarcon: vi.fn(),
    ...overrides,
  });
  const ready = () => {
    const socket = sockets[sockets.length - 1];
    socket.open();
    socket.fire('message', { data: '{"type":"ready"}' });
    return socket;
  };
  return { coordinator, engine, sockets, ready, updateSettings, setMeeting: (value: boolean) => (meeting = value) };
}

describe('VoiceModeCoordinator', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts, listens after ready, relays frames and playback, and stops with enabled persisted off', async () => {
    const { coordinator, engine, ready, updateSettings } = makeCoordinator();
    await coordinator.start();
    expect(coordinator.phase.kind).toBe('starting');
    expect(engine.isRunning).toBe(true);
    const socket = ready();
    expect(coordinator.phase.kind).toBe('listening');
    expect(updateSettings).toHaveBeenCalledWith({ enabled: true });
    engine.handlers!.onFrame(new Uint8Array([1, 2, 3]));
    expect(socket.sent.some((item) => item instanceof Uint8Array)).toBe(true);
    const frame = new Uint8Array([2, 5, 0, 0, 0, 1, 0]);
    socket.fire('message', { data: frame.buffer });
    expect(engine.enqueuePlayback).toHaveBeenCalledWith(5, new Uint8Array([1, 0]));
    engine.handlers!.onPlaybackIdle(5);
    expect(socket.text().pop()).toEqual({ speech_id: 5, type: 'playback_idle' });
    const stopping = coordinator.stop();
    expect(socket.text().pop()).toEqual({ type: 'stop' });
    socket.fire('close', { code: 1000, reason: '' });
    await vi.advanceTimersByTimeAsync(200);
    await stopping;
    expect(coordinator.phase.kind).toBe('off');
    expect(updateSettings).toHaveBeenLastCalledWith({ enabled: false });
    expect(engine.isRunning).toBe(false);
  });

  it('fails without the pack, with another session, and with a denied microphone', async () => {
    const missing = makeCoordinator({ getStatus: async () => ({ pack: { state: 'not_installed' }, settings: { enabled: false }, session_active: false }) });
    await missing.coordinator.start();
    expect(missing.coordinator.phase).toEqual({ kind: 'failed', message: 'Install the Voice Mode download first.' });
    const busy = makeCoordinator({ getStatus: async () => ({ pack: { state: 'installed' }, settings: { enabled: false }, session_active: true }) });
    await busy.coordinator.start();
    expect(busy.coordinator.phase).toEqual({ kind: 'failed', message: 'Another Voice Mode session is already running.' });
    const denied = makeCoordinator();
    denied.engine.startError = new VoiceEngineError('mic denied');
    await denied.coordinator.start();
    expect(denied.coordinator.phase).toEqual({ kind: 'failed', message: 'mic denied' });
    expect(denied.sockets).toHaveLength(0);
  });

  it('reconnects with backoff after an unexpected close and fails on a rejected connection', async () => {
    const { coordinator, sockets, ready } = makeCoordinator();
    await coordinator.start();
    ready();
    sockets[0].fire('close', { code: 1006, reason: '' });
    await vi.advanceTimersByTimeAsync(0);
    expect(coordinator.phase.kind).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(2);
    ready();
    expect(coordinator.phase.kind).toBe('listening');
    sockets[1].fire('close', { code: 4400, reason: '' });
    await vi.advanceTimersByTimeAsync(0);
    expect(coordinator.phase).toEqual({ kind: 'failed', message: 'Voice Mode rejected the connection.' });
  });

  it('ends quietly when the person ends the session by voice and fails with a reported server error', async () => {
    const byVoice = makeCoordinator();
    await byVoice.coordinator.start();
    const socket = byVoice.ready();
    socket.fire('message', { data: '{"type":"closed","reason":"user_request"}' });
    socket.fire('close', { code: 1000, reason: '' });
    await vi.advanceTimersByTimeAsync(0);
    expect(byVoice.coordinator.phase.kind).toBe('off');
    expect(byVoice.updateSettings).toHaveBeenLastCalledWith({ enabled: false });
    const failing = makeCoordinator();
    await failing.coordinator.start();
    const second = failing.ready();
    second.fire('message', { data: '{"type":"error","code":"x","message":"The model failed."}' });
    second.fire('close', { code: 1011, reason: '' });
    await vi.advanceTimersByTimeAsync(0);
    expect(failing.coordinator.phase).toEqual({ kind: 'failed', message: 'The model failed.' });
  });

  it('suspends for a meeting recording and for mute, releasing and retaking the microphone', async () => {
    const { coordinator, engine, ready, setMeeting } = makeCoordinator();
    await coordinator.start();
    const socket = ready();
    setMeeting(true);
    coordinator.meetingRecordingChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(coordinator.phase).toEqual({ kind: 'suspended', message: 'A meeting is being recorded, so Voice Mode is paused.' });
    expect(engine.isRunning).toBe(false);
    expect(socket.text().pop()).toEqual({ reason: 'meeting', type: 'suspend' });
    coordinator.setMuted(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(coordinator.phase).toEqual({ kind: 'suspended', message: 'Voice Mode is muted and has released the microphone.' });
    setMeeting(false);
    coordinator.meetingRecordingChanged();
    coordinator.setMuted(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(coordinator.phase.kind).toBe('listening');
    expect(engine.isRunning).toBe(true);
    expect(socket.text().pop()).toEqual({ type: 'resume' });
  });

  it('refuses enrollment during a meeting and reports an enrollment that ends early', async () => {
    const blocked = makeCoordinator();
    blocked.setMeeting(true);
    await blocked.coordinator.startEnrollment();
    expect(blocked.coordinator.lastEnrollmentResult).toBe('Stop the meeting recording before setting up your voiceprint.');
    const { coordinator, sockets, ready } = makeCoordinator();
    await coordinator.startEnrollment();
    expect(sockets[0].url).toContain('mode=enrollment');
    ready();
    sockets[0].fire('message', { data: '{"type":"enrollment_progress","seconds":3,"segments":1,"target_seconds":20,"prompt":"Say hi"}' });
    expect(coordinator.enrollmentProgress).toMatchObject({ seconds: 3, prompt: 'Say hi' });
    sockets[0].fire('close', { code: 1000, reason: '' });
    await vi.advanceTimersByTimeAsync(0);
    expect(coordinator.phase.kind).toBe('off');
    expect(coordinator.lastEnrollmentResult).toBe('Voiceprint setup ended before it finished.');
    expect(coordinator.enrollmentProgress).toBeNull();
  });

  it('restarts the engine on a configuration change and reports dropped speech idle', async () => {
    const { coordinator, engine, ready } = makeCoordinator();
    await coordinator.start();
    const socket = ready();
    engine.handlers!.onConfigurationChange();
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.starts).toBe(2);
    expect(socket.text().pop()).toEqual({ speech_id: 9, type: 'playback_idle' });
  });

  it('describes failures in plain language', () => {
    expect(voiceModeFailureText(new Error('HTTP 409 GET /voice-mode/status: busy'))).toContain('conflicts with its current state');
    expect(voiceModeFailureText(new Error('HTTP 500 GET /voice-mode/status: x'))).toBe("Basil's backend returned an error (500) for Voice Mode.");
    expect(voiceModeFailureText(new TypeError('fetch failed'))).toBe("Basil's backend is not available yet.");
  });
});
