/** Wire constants and codecs for the `/voice-mode/ws` WebSocket, and one connection to it. The contract is defined in `.cursor/plans/voice-mode/01-protocol-and-storage-contract.md`. */

export const VOICE_PROTOCOL_VERSION = 1;
export const SERVER_AUDIO_TAG = 0x02;
/** One 1280-sample Int16 client frame plus its tag byte. */
export const CLIENT_FRAME_BYTES = 1 + 1280 * 2;
/** Frames are dropped while more than this many (4 seconds) are already waiting to be sent. */
export const MAXIMUM_IN_FLIGHT_FRAMES = 50;

export type VoiceOutputRoute = 'headphones' | 'speaker' | 'unknown';
export type VoiceSessionKind = 'session' | 'enrollment';
export type VoiceServerState = 'idle' | 'engaged' | 'thinking' | 'speaking' | 'suspended';

export interface VoiceEnrollmentProgress {
  seconds: number;
  segments: number;
  targetSeconds: number;
  prompt: string;
}

export type VoiceServerEvent =
  | { type: 'ready'; mode: string; entryMode: string; voice: string }
  | { type: 'state'; state: VoiceServerState }
  | { type: 'heard'; text: string }
  | { type: 'speechStart'; id: number; text: string }
  | { type: 'speechEnd'; id: number }
  | { type: 'stopPlayback' }
  | { type: 'earcon'; name: string }
  | { type: 'enrollmentProgress'; progress: VoiceEnrollmentProgress }
  | { type: 'enrollmentComplete'; seconds: number; segments: number }
  | { type: 'error'; code: string; message: string }
  | { type: 'closed'; reason: string };

export type VoiceClientMessage =
  | { type: 'hello'; route: VoiceOutputRoute }
  | { type: 'outputRoute'; route: VoiceOutputRoute }
  | { type: 'playbackStarted'; id: number }
  | { type: 'playbackIdle'; id: number }
  | { type: 'suspend'; reason: string }
  | { type: 'resume' }
  | { type: 'stop' }
  | { type: 'ping' };

const SERVER_STATES = new Set<VoiceServerState>(['idle', 'engaged', 'thinking', 'speaking', 'suspended']);

function unsigned32(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff ? value : null;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

/** Decodes one server text frame. Unknown or malformed frames return null and are ignored by the session. */
export function decodeVoiceServerEvent(raw: string): VoiceServerEvent | null {
  let object: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    object = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (object.type) {
    case 'ready':
      return { type: 'ready', mode: text(object.mode, 'session'), entryMode: text(object.entry_mode, 'wake_word'), voice: text(object.voice, '') };
    case 'state':
      return typeof object.state === 'string' && SERVER_STATES.has(object.state as VoiceServerState) ? { type: 'state', state: object.state as VoiceServerState } : null;
    case 'heard':
      return typeof object.text === 'string' ? { type: 'heard', text: object.text } : null;
    case 'speech_start': {
      const id = unsigned32(object.speech_id);
      return id === null ? null : { type: 'speechStart', id, text: text(object.text, '') };
    }
    case 'speech_end': {
      const id = unsigned32(object.speech_id);
      return id === null ? null : { type: 'speechEnd', id };
    }
    case 'stop_playback':
      return { type: 'stopPlayback' };
    case 'earcon':
      return typeof object.name === 'string' ? { type: 'earcon', name: object.name } : null;
    case 'enrollment_progress': {
      const seconds = finite(object.seconds);
      const segments = finite(object.segments);
      if (seconds === null || segments === null) return null;
      return { type: 'enrollmentProgress', progress: { seconds, segments: Math.trunc(segments), targetSeconds: finite(object.target_seconds) ?? 20, prompt: text(object.prompt, '') } };
    }
    case 'enrollment_complete': {
      const seconds = finite(object.seconds);
      const segments = finite(object.segments);
      return seconds === null || segments === null ? null : { type: 'enrollmentComplete', seconds, segments: Math.trunc(segments) };
    }
    case 'error':
      return { type: 'error', code: text(object.code, 'unknown'), message: text(object.message, 'Voice Mode reported an error.') };
    case 'closed':
      return { type: 'closed', reason: text(object.reason, 'unknown') };
    default:
      return null;
  }
}

/** The JSON text frame for one client message, with sorted keys like the Mac app's encoder. */
export function encodeVoiceClientMessage(message: VoiceClientMessage): string {
  switch (message.type) {
    case 'hello':
      return JSON.stringify({ output_route: message.route, protocol: VOICE_PROTOCOL_VERSION, type: 'hello' });
    case 'outputRoute':
      return JSON.stringify({ route: message.route, type: 'output_route' });
    case 'playbackStarted':
      return JSON.stringify({ speech_id: message.id, type: 'playback_started' });
    case 'playbackIdle':
      return JSON.stringify({ speech_id: message.id, type: 'playback_idle' });
    case 'suspend':
      return JSON.stringify({ reason: message.reason, type: 'suspend' });
    case 'resume':
    case 'stop':
    case 'ping':
      return JSON.stringify({ type: message.type });
  }
}

/** One server audio frame: tag byte, little-endian uint32 speech id, then little-endian Int16 samples at 24 kHz. */
export function parseServerAudioFrame(data: Uint8Array): { speechId: number; pcm: Uint8Array } | null {
  if (data.length <= 5 || data[0] !== SERVER_AUDIO_TAG || (data.length - 5) % 2 !== 0) return null;
  const speechId = (data[1] | (data[2] << 8) | (data[3] << 16) | (data[4] << 24)) >>> 0;
  return { speechId, pcm: data.subarray(5) };
}

export interface VoiceSocketLike {
  readonly readyState: number;
  readonly bufferedAmount: number;
  binaryType: string;
  send(data: string | Uint8Array): void;
  close(code?: number): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close', listener: (event: { code: number; reason: string }) => void): void;
  addEventListener(type: 'error', listener: () => void): void;
  addEventListener(type: 'open', listener: () => void): void;
}

export type VoiceSocketFactory = (url: string, protocols: string[]) => VoiceSocketLike;

const OPEN = 1;

/** One WebSocket connection to `/voice-mode/ws`. The coordinator owns the lifecycle and creates a new instance per connection attempt. */
export class VoiceModeSession {
  onEvent: ((event: VoiceServerEvent) => void) | null = null;
  onAudio: ((speechId: number, pcm: Uint8Array) => void) | null = null;
  /** WebSocket close code (0 when the connection failed before a close frame) and a short detail. */
  onClose: ((code: number, detail: string) => void) | null = null;

  private socket: VoiceSocketLike | null = null;
  private audioEnabled = false;
  private pendingText: string[] = [];
  private closeReportedFlag = false;

  constructor(
    readonly kind: VoiceSessionKind,
    private readonly createSocket: VoiceSocketFactory,
  ) {}

  get closeReported(): boolean {
    return this.closeReportedFlag;
  }

  connect(port: number, token: string | null, route: VoiceOutputRoute): void {
    const url = `ws://127.0.0.1:${port}/voice-mode/ws?client=native&mode=${this.kind}`;
    const socket = this.createSocket(url, token ? ['basil.v1', `basil.token.${token}`] : ['basil.v1']);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return;
      for (const message of this.pendingText.splice(0)) socket.send(message);
    });
    socket.addEventListener('message', (event) => {
      if (this.socket !== socket) return;
      if (typeof event.data === 'string') {
        const decoded = decodeVoiceServerEvent(event.data);
        if (decoded) this.onEvent?.(decoded);
        return;
      }
      const bytes = event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : ArrayBuffer.isView(event.data) ? new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength) : null;
      const frame = bytes ? parseServerAudioFrame(bytes) : null;
      if (frame) this.onAudio?.(frame.speechId, frame.pcm);
    });
    socket.addEventListener('close', (event) => {
      if (this.socket !== socket) return;
      this.reportClose(event.code ?? 0, event.reason ?? '');
    });
    socket.addEventListener('error', () => {
      if (this.socket !== socket || socket.readyState === OPEN) return;
      this.reportClose(0, 'The Voice Mode connection failed.');
    });
    this.send({ type: 'hello', route });
  }

  send(message: VoiceClientMessage): void {
    const socket = this.socket;
    if (!socket) return;
    const encoded = encodeVoiceClientMessage(message);
    if (socket.readyState === OPEN) socket.send(encoded);
    else this.pendingText.push(encoded);
  }

  setAudioEnabled(enabled: boolean): void {
    this.audioEnabled = enabled;
  }

  /** Sends one client audio frame. Frames are dropped before `ready`, after close, and when about 4 seconds of audio is already waiting to be sent. */
  sendAudio(frame: Uint8Array): void {
    const socket = this.socket;
    if (!this.audioEnabled || !socket || socket.readyState !== OPEN) return;
    if (socket.bufferedAmount > MAXIMUM_IN_FLIGHT_FRAMES * CLIENT_FRAME_BYTES) return;
    socket.send(frame);
  }

  /** Asks the server to end the session, then waits up to 1.5 seconds for the close to arrive before closing the socket. */
  async finish(): Promise<void> {
    if (!this.socket || this.closeReportedFlag) {
      this.close();
      return;
    }
    this.audioEnabled = false;
    this.send({ type: 'stop' });
    for (let attempt = 0; attempt < 15 && !this.closeReportedFlag; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    this.close();
  }

  /** Closes the socket without reporting a close to the coordinator. */
  close(): void {
    this.closeReportedFlag = true;
    this.audioEnabled = false;
    this.pendingText = [];
    const socket = this.socket;
    this.socket = null;
    try {
      socket?.close(1000);
    } catch {
      // Already closed.
    }
  }

  private reportClose(code: number, detail: string): void {
    if (this.closeReportedFlag) return;
    this.closeReportedFlag = true;
    this.audioEnabled = false;
    this.socket = null;
    this.onClose?.(code, detail);
  }
}
