import { MicrophoneStartupCanceledError } from '../nativeHelper/microphoneCapture';

export type BoardVoiceSurface = 'home' | 'conversation';

/** `BasilBoardVoiceCaptureSurface`. */
export const BOARD_VOICE_SURFACES: Record<
  BoardVoiceSurface,
  { flowContext: string; transcribePath: string; audioFilename: string; stateCallback: string; finishedCallback: string }
> = {
  home: {
    flowContext: 'basil_board_home',
    transcribePath: '/api/v1/basil-board/home/transcribe',
    audioFilename: 'home_turn.wav',
    stateCallback: 'onVoiceCaptureState',
    finishedCallback: 'onVoiceCaptureFinished',
  },
  conversation: {
    flowContext: 'basil_board_conversation',
    transcribePath: '/api/v1/basil-board/conversation/transcribe',
    audioFilename: 'conversation_turn.wav',
    stateCallback: 'onConversationVoiceCaptureState',
    finishedCallback: 'onConversationVoiceCaptureFinished',
  },
};

const TRANSCRIBE_TIMEOUT_MS = 60_000;

export interface BoardVoiceMicrophone {
  start(owner: string): Promise<void>;
  stop(): Buffer;
}

export interface BoardVoiceCaptureDeps {
  microphone: BoardVoiceMicrophone;
  postMultipart(routePath: string, form: FormData, timeoutMs?: number): Promise<{ status: number; data: unknown }>;
  emit(windowId: string, callback: string, payload: Record<string, unknown>): void;
}

interface ActiveCapture {
  windowId: string;
  surface: BoardVoiceSurface;
  generation: number;
}

/** Port of `BasilBoardWebView.startVoiceCapture` and `finishVoiceCapture`: the Home and conversation microphone buttons record one turn and hand back its transcription. */
export class BoardVoiceCapture {
  private active: ActiveCapture | null = null;
  private generation = 0;

  constructor(private readonly deps: BoardVoiceCaptureDeps) {}

  get isActive(): boolean {
    return this.active !== null;
  }

  start(windowId: string, surface: BoardVoiceSurface): void {
    if (this.active) {
      this.emitState(windowId, surface, 'error', 'Another BasilBoard voice capture is already active.');
      this.emitFinished(windowId, surface, { error: 'capture_already_active' });
      return;
    }
    const capture: ActiveCapture = { windowId, surface, generation: ++this.generation };
    this.active = capture;
    this.emitState(windowId, surface, 'starting');
    void this.deps.microphone.start(BOARD_VOICE_SURFACES[surface].flowContext).then(
      () => {
        if (this.active !== capture) return;
        this.emitState(windowId, surface, 'recording');
      },
      (error: unknown) => {
        if (error instanceof MicrophoneStartupCanceledError || this.active !== capture) return;
        this.active = null;
        const message = error instanceof Error ? error.message : String(error);
        this.emitState(windowId, surface, 'error', message);
        this.emitFinished(windowId, surface, { error: message });
      },
    );
  }

  finish(windowId: string, surface: BoardVoiceSurface, canceled: boolean): void {
    const capture = this.active;
    if (!capture || capture.windowId !== windowId || capture.surface !== surface) return;
    const audio = this.deps.microphone.stop();
    if (canceled) {
      this.active = null;
      this.emitState(windowId, surface, 'idle');
      this.emitFinished(windowId, surface, { error: 'canceled' });
      return;
    }
    this.emitState(windowId, surface, 'processing');
    if (audio.length === 0) {
      this.active = null;
      this.emitState(windowId, surface, 'error', 'No audio captured');
      this.emitFinished(windowId, surface, { error: 'no_audio' });
      return;
    }
    void this.upload(audio, surface).then(
      (transcription) => {
        if (this.active !== capture) return;
        this.active = null;
        this.emitState(windowId, surface, 'idle');
        this.emitFinished(windowId, surface, { transcription });
      },
      (error: unknown) => {
        if (this.active !== capture) return;
        this.active = null;
        const message = error instanceof Error ? error.message : String(error);
        this.emitState(windowId, surface, 'error', message);
        this.emitFinished(windowId, surface, { error: message });
      },
    );
  }

  /** The window that owned the capture closed: release the microphone so it does not keep recording for a page that is gone. */
  windowClosed(windowId: string): void {
    if (this.active?.windowId !== windowId) return;
    this.active = null;
    this.deps.microphone.stop();
  }

  /** `uploadVoiceTranscription`: the raw recording as a multipart `audio_file`. */
  private async upload(audio: Buffer, surface: BoardVoiceSurface): Promise<string> {
    const config = BOARD_VOICE_SURFACES[surface];
    const form = new FormData();
    form.append('audio_file', new Blob([new Uint8Array(audio)], { type: 'audio/wav' }), config.audioFilename);
    const response = await this.deps.postMultipart(config.transcribePath, form, TRANSCRIBE_TIMEOUT_MS);
    if (response.status < 200 || response.status > 299) throw new Error('Transcription upload failed');
    const data = response.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid transcription response');
    const json = data as Record<string, unknown>;
    const transcription = typeof json.transcription === 'string' ? json.transcription : '';
    if (json.success !== true || !transcription) {
      throw new Error(typeof json.error_code === 'string' && json.error_code ? json.error_code : 'transcription_failed');
    }
    return transcription;
  }

  private emitState(windowId: string, surface: BoardVoiceSurface, state: string, error?: string): void {
    this.deps.emit(windowId, BOARD_VOICE_SURFACES[surface].stateCallback, { state, ...(error ? { error } : {}) });
  }

  private emitFinished(windowId: string, surface: BoardVoiceSurface, payload: Record<string, unknown>): void {
    this.deps.emit(windowId, BOARD_VOICE_SURFACES[surface].finishedCallback, payload);
  }
}
