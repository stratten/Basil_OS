import { VoiceModeSession, type VoiceEnrollmentProgress, type VoiceOutputRoute, type VoiceServerEvent, type VoiceSessionKind, type VoiceSocketFactory } from './voiceModeSession';

export type VoiceModePhase =
  | { kind: 'off' }
  | { kind: 'starting' }
  | { kind: 'listening' }
  | { kind: 'suspended'; message: string }
  | { kind: 'reconnecting' }
  | { kind: 'enrolling' }
  | { kind: 'failed'; message: string };

export type VoiceRouteOverride = 'automatic' | 'headphones' | 'speaker';

/** The microphone, echo cancellation, and speaker playback. The helper owns the audio hardware; this is its host-side handle. */
export interface VoiceAudioEngineLike {
  readonly isRunning: boolean;
  /** Throws `VoiceEngineError` when the microphone or audio engine cannot start. */
  start(): Promise<void>;
  /** Stops capture and playback and returns the speech ids that were scheduled but never reported idle. */
  stop(): Promise<number[]>;
  enqueuePlayback(speechId: number, pcm: Uint8Array): void;
  speechEnded(speechId: number): void;
  stopPlayback(): void;
  setHandlers(handlers: VoiceAudioEngineHandlers | null): void;
  /** Set once. The level outlives each session so the final 0 sent when capture stops still reaches the meter. */
  setLevelHandler(handler: (level: number) => void): void;
}

export interface VoiceAudioEngineHandlers {
  onFrame(frame: Uint8Array): void;
  onPlaybackStarted(speechId: number): void;
  onPlaybackIdle(speechId: number): void;
  onConfigurationChange(): void;
}

/** An engine failure whose message is shown to the person as is. */
export class VoiceEngineError extends Error {}

export const MICROPHONE_DENIED_MESSAGE =
  'Basil needs microphone access for Voice Mode. Allow it in System Settings under Privacy and Security, then start Voice Mode again.';

export interface VoiceModeStatus {
  pack: { state: string };
  settings: { enabled: boolean };
  session_active: boolean;
}

export interface VoiceModeCoordinatorDeps {
  engine: VoiceAudioEngineLike;
  createSocket: VoiceSocketFactory;
  getPort(): number;
  getHostToken(): string | null;
  getStatus(): Promise<VoiceModeStatus>;
  updateSettings(update: { enabled: boolean }): Promise<unknown>;
  detectOutputRoute(): Promise<VoiceOutputRoute>;
  getRouteOverride(): VoiceRouteOverride;
  isMeetingRecording(): boolean;
  microphonePermission(): string;
  waitUntilBackendAvailable(): Promise<boolean>;
  playEarcon(name: string): void;
  log?(message: string): void;
}

const MAXIMUM_RECONNECT_ATTEMPTS = 20;
const MEETING_MESSAGE = 'A meeting is being recorded, so Voice Mode is paused.';
const MUTED_MESSAGE = 'Voice Mode is muted and has released the microphone.';
const ROUTE_POLL_MS = 2_000;
const MEETING_POLL_MS = 5_000;

export function effectiveRoute(override: VoiceRouteOverride, detected: VoiceOutputRoute): VoiceOutputRoute {
  return override === 'automatic' ? detected : override;
}

/** A plain-language description of a failed Voice Mode request, from the backend client's `HTTP <status> ...` errors. */
export function voiceModeFailureText(error: unknown): string {
  if (error instanceof VoiceEngineError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  const status = /^HTTP (\d{3}) /.exec(message)?.[1];
  if (status === '409') return 'Voice Mode is running or the request conflicts with its current state. Stop Voice Mode, then try again.';
  if (status) return `Basil's backend returned an error (${status}) for Voice Mode.`;
  // `fetch` rejects with a TypeError when the connection is refused and an AbortError when the request times out.
  if (error instanceof TypeError || (error instanceof Error && error.name === 'AbortError')) return "Basil's backend is not available yet.";
  return message;
}

/** Voice Mode's state machine, ported from `VoiceModeCoordinator.swift`: one session or voiceprint enrollment at a time, reconnect with backoff, and suspension while a meeting records or the person has muted it. */
export class VoiceModeCoordinator {
  private phaseValue: VoiceModePhase = { kind: 'off' };
  private enrollmentProgressValue: VoiceEnrollmentProgress | null = null;
  private lastEnrollmentResultValue: string | null = null;
  private outputRouteValue: VoiceOutputRoute = 'unknown';
  private mutedValue = false;
  private readonly changeListeners = new Set<() => void>();
  private readonly levelListeners = new Set<(level: number) => void>();
  private session: VoiceModeSession | null = null;
  private activeKind: VoiceSessionKind = 'session';
  private wantsRunning = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectGeneration = 0;
  private pendingFailure: string | null = null;
  private endedByVoice = false;
  private enrollmentFinished = false;
  private isRestartingEngine = false;
  private meetingSuspended = false;
  private appliedMeetingSuspended = false;
  private isApplyingMeetingState = false;
  private meetingTimer: NodeJS.Timeout | null = null;
  private routeTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: VoiceModeCoordinatorDeps) {
    deps.engine.setLevelHandler((level) => {
      for (const listener of this.levelListeners) listener(level);
    });
  }

  get phase(): VoiceModePhase {
    return this.phaseValue;
  }
  get enrollmentProgress(): VoiceEnrollmentProgress | null {
    return this.enrollmentProgressValue;
  }
  get lastEnrollmentResult(): string | null {
    return this.lastEnrollmentResultValue;
  }
  get outputRoute(): VoiceOutputRoute {
    return this.outputRouteValue;
  }
  get isMuted(): boolean {
    return this.mutedValue;
  }
  get isRunning(): boolean {
    const kind = this.phaseValue.kind;
    return kind === 'starting' || kind === 'listening' || kind === 'suspended' || kind === 'reconnecting' || kind === 'enrolling';
  }

  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** The microphone level, 0 to 1, pushed about 15 times a second while the engine captures and once more as 0 when capture stops. */
  onLevel(listener: (level: number) => void): () => void {
    this.levelListeners.add(listener);
    return () => this.levelListeners.delete(listener);
  }

  /** Re-reads the output route immediately, so a route picker change does not wait for the next two-second poll. */
  refreshOutputRoute(): void {
    void this.pollRoute();
  }

  // Start and stop

  async start(): Promise<void> {
    if (this.isRunning) return;
    this.mutedValue = false;
    this.pendingFailure = null;
    this.endedByVoice = false;
    this.wantsRunning = true;
    this.reconnectAttempt = 0;
    this.setPhase({ kind: 'starting' });
    this.evaluateMeetingState();
    try {
      const status = await this.deps.getStatus();
      if (status.pack?.state !== 'installed') return this.fail('Install the Voice Mode download first.');
      if (status.session_active) return this.fail('Another Voice Mode session is already running.');
      if (!this.wantsRunning) return;
      this.startMeetingWatch();
      await this.openSession('session');
    } catch (error) {
      await this.teardownTransport();
      this.fail(voiceModeFailureText(error));
    }
  }

  /** The person pressed Stop. Persists `enabled = false` so a relaunch does not resume. */
  async stop(): Promise<void> {
    const kind = this.activeKind;
    this.wantsRunning = false;
    this.mutedValue = false;
    this.cancelReconnect();
    if (this.session) await this.session.finish();
    await this.teardownTransport();
    this.pendingFailure = null;
    this.setPhase({ kind: 'off' });
    if (kind === 'session') this.persistEnabled(false);
  }

  /** Called while the app quits. Leaves `enabled` untouched so the next launch resumes. */
  async stopForTermination(): Promise<void> {
    this.wantsRunning = false;
    this.cancelReconnect();
    await this.teardownTransport();
  }

  /** Called once the backend is available at launch. Resumes only when the person left Voice Mode on and microphone permission was already granted. */
  async resumeIfEnabledAtLaunch(): Promise<void> {
    if (this.phaseValue.kind !== 'off' || this.deps.microphonePermission() !== 'granted') return;
    let status: VoiceModeStatus;
    try {
      status = await this.deps.getStatus();
    } catch {
      return;
    }
    if (!status.settings?.enabled || status.pack?.state !== 'installed' || status.session_active) return;
    await this.start();
  }

  async startEnrollment(): Promise<void> {
    if (this.isRunning) return;
    this.evaluateMeetingState();
    if (this.meetingSuspended) {
      this.lastEnrollmentResultValue = 'Stop the meeting recording before setting up your voiceprint.';
      this.emitChange();
      return;
    }
    this.enrollmentFinished = false;
    this.enrollmentProgressValue = null;
    this.lastEnrollmentResultValue = null;
    this.pendingFailure = null;
    this.wantsRunning = false;
    this.setPhase({ kind: 'enrolling' });
    try {
      const status = await this.deps.getStatus();
      if (status.pack?.state !== 'installed') return this.fail('Install the Voice Mode download first.');
      if (status.session_active) return this.fail('Another Voice Mode session is already running.');
      await this.openSession('enrollment');
    } catch (error) {
      await this.teardownTransport();
      this.fail(voiceModeFailureText(error));
    }
  }

  /** Mutes or unmutes the running session. Muting releases the microphone without ending the session. Ignored when no ordinary session is running, so a voiceprint setup is never muted. */
  setMuted(muted: boolean): void {
    if (muted === this.mutedValue || !this.isRunning || this.activeKind !== 'session') return;
    this.mutedValue = muted;
    this.emitChange();
    void this.applyMeetingState();
  }

  /** A meeting recording started or stopped. */
  meetingRecordingChanged(): void {
    this.evaluateMeetingState();
  }

  // Session lifecycle

  private async openSession(kind: VoiceSessionKind): Promise<void> {
    const { engine } = this.deps;
    const session = new VoiceModeSession(kind, this.deps.createSocket);
    this.session = session;
    this.activeKind = kind;
    this.appliedMeetingSuspended = kind === 'session' && this.shouldBeSuspended;
    engine.setHandlers({
      onFrame: (frame) => {
        if (this.session === session) session.sendAudio(frame);
      },
      onPlaybackStarted: (id) => {
        if (this.session === session) session.send({ type: 'playbackStarted', id });
      },
      onPlaybackIdle: (id) => {
        if (this.session === session) session.send({ type: 'playbackIdle', id });
      },
      onConfigurationChange: () => void this.restartEngine(),
    });
    session.onEvent = (event) => {
      if (this.session === session) this.handle(event);
    };
    session.onAudio = (id, pcm) => {
      if (this.session === session) engine.enqueuePlayback(id, pcm);
    };
    session.onClose = (code, detail) => {
      if (this.session === session) void this.handleClose(code, detail);
    };
    if (!this.appliedMeetingSuspended) {
      try {
        await engine.start();
      } catch (error) {
        await this.teardownTransport();
        throw error;
      }
    }
    if (this.session !== session) {
      await engine.stop();
      return;
    }
    this.outputRouteValue = effectiveRoute(this.deps.getRouteOverride(), await this.deps.detectOutputRoute().catch((): VoiceOutputRoute => 'unknown'));
    this.startRouteMonitor();
    this.emitChange();
    session.connect(this.deps.getPort(), this.deps.getHostToken(), this.outputRouteValue);
  }

  private async teardownTransport(): Promise<void> {
    const { engine } = this.deps;
    const session = this.session;
    this.session = null;
    session?.close();
    this.stopRouteMonitor();
    if (engine.isRunning) await engine.stop().catch(() => []);
    if (!this.session) engine.setHandlers(null);
  }

  private fail(message: string): void {
    this.wantsRunning = false;
    this.mutedValue = false;
    this.cancelReconnect();
    this.setPhase({ kind: 'failed', message });
  }

  private persistEnabled(enabled: boolean): void {
    void this.deps.updateSettings({ enabled }).catch(() => undefined);
  }

  // Server events

  private handle(event: VoiceServerEvent): void {
    switch (event.type) {
      case 'ready':
        this.reconnectAttempt = 0;
        this.session?.setAudioEnabled(true);
        if (this.activeKind === 'enrollment') {
          this.setPhase({ kind: 'enrolling' });
          return;
        }
        if (this.appliedMeetingSuspended) {
          this.session?.send({ type: 'suspend', reason: this.suspendReason });
          this.setPhase({ kind: 'suspended', message: this.suspendMessage });
        } else {
          this.setPhase({ kind: 'listening' });
        }
        this.persistEnabled(true);
        void this.applyMeetingState();
        return;
      case 'state':
      case 'heard':
      case 'speechStart':
        // The backend publishes what was heard, what is spoken, and the session phase on the shared event bus, and the page renders them from there.
        return;
      case 'speechEnd':
        this.deps.engine.speechEnded(event.id);
        return;
      case 'stopPlayback':
        this.deps.engine.stopPlayback();
        return;
      case 'earcon':
        this.deps.playEarcon(event.name);
        return;
      case 'enrollmentProgress':
        this.enrollmentProgressValue = event.progress;
        this.emitChange();
        return;
      case 'enrollmentComplete':
        this.enrollmentFinished = true;
        this.lastEnrollmentResultValue = `Voiceprint saved from ${event.segments} phrases.`;
        this.emitChange();
        return;
      case 'error':
        this.pendingFailure = event.message;
        return;
      case 'closed':
        if (event.reason === 'user_request') this.endedByVoice = true;
        return;
    }
  }

  private async handleClose(code: number, _detail: string): Promise<void> {
    const kind = this.activeKind;
    await this.teardownTransport();
    if (kind === 'enrollment') {
      if (!this.enrollmentFinished) this.lastEnrollmentResultValue = this.pendingFailure ?? 'Voiceprint setup ended before it finished.';
      this.pendingFailure = null;
      this.enrollmentProgressValue = null;
      this.setPhase({ kind: 'off' });
      return;
    }
    if (this.pendingFailure !== null) {
      const message = this.pendingFailure;
      this.pendingFailure = null;
      this.persistEnabled(false);
      return this.fail(message);
    }
    if (this.endedByVoice) {
      this.endedByVoice = false;
      this.wantsRunning = false;
      this.persistEnabled(false);
      this.setPhase({ kind: 'off' });
      return;
    }
    if (code === 4409) return this.fail('Another Voice Mode session is already running.');
    if (code === 4400) return this.fail('Voice Mode rejected the connection.');
    if (this.wantsRunning) this.scheduleReconnect();
    else this.setPhase({ kind: 'off' });
  }

  private scheduleReconnect(): void {
    this.reconnectAttempt += 1;
    if (this.reconnectAttempt > MAXIMUM_RECONNECT_ATTEMPTS) {
      this.fail('Voice Mode lost its connection to Basil and could not reconnect.');
      return;
    }
    this.setPhase({ kind: 'reconnecting' });
    const delaySeconds = Math.min(30, 1 << Math.min(this.reconnectAttempt - 1, 5));
    this.cancelReconnect();
    const generation = this.reconnectGeneration;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void (async () => {
        if (generation !== this.reconnectGeneration || !this.wantsRunning) return;
        if (!(await this.deps.waitUntilBackendAvailable())) return;
        if (generation !== this.reconnectGeneration || !this.wantsRunning) return;
        try {
          this.setPhase({ kind: 'starting' });
          await this.openSession('session');
        } catch (error) {
          await this.teardownTransport();
          if (error instanceof VoiceEngineError) this.fail(voiceModeFailureText(error));
          else this.scheduleReconnect();
        }
      })();
    }, delaySeconds * 1000);
  }

  private cancelReconnect(): void {
    this.reconnectGeneration += 1;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  // Engine configuration changes

  private async restartEngine(): Promise<void> {
    const { engine } = this.deps;
    if (!this.session || !engine.isRunning || this.isRestartingEngine) return;
    this.isRestartingEngine = true;
    try {
      const pending = await engine.stop();
      try {
        await engine.start();
      } catch (error) {
        await this.teardownTransport();
        this.fail(voiceModeFailureText(error));
        return;
      }
      for (const id of pending) this.session?.send({ type: 'playbackIdle', id });
    } finally {
      this.isRestartingEngine = false;
    }
  }

  // Output route

  private startRouteMonitor(): void {
    this.stopRouteMonitor();
    this.routeTimer = setInterval(() => void this.pollRoute(), ROUTE_POLL_MS);
  }

  private stopRouteMonitor(): void {
    if (this.routeTimer) clearInterval(this.routeTimer);
    this.routeTimer = null;
  }

  private async pollRoute(): Promise<void> {
    const detected = await this.deps.detectOutputRoute().catch((): VoiceOutputRoute => 'unknown');
    const route = effectiveRoute(this.deps.getRouteOverride(), detected);
    if (route === this.outputRouteValue) return;
    this.outputRouteValue = route;
    this.session?.send({ type: 'outputRoute', route });
    this.emitChange();
  }

  // Meeting suspend and mute

  /** Voice Mode is suspended while a meeting is being recorded and while the person has muted it. Both release the microphone the same way, so they share one path. */
  private get shouldBeSuspended(): boolean {
    return this.meetingSuspended || this.mutedValue;
  }
  private get suspendReason(): string {
    return this.mutedValue ? 'muted' : 'meeting';
  }
  private get suspendMessage(): string {
    return this.mutedValue ? MUTED_MESSAGE : MEETING_MESSAGE;
  }

  private evaluateMeetingState(): void {
    const active = this.deps.isMeetingRecording();
    if (active === this.meetingSuspended) return;
    this.meetingSuspended = active;
    void this.applyMeetingState();
  }

  private startMeetingWatch(): void {
    if (this.meetingTimer) clearInterval(this.meetingTimer);
    this.meetingTimer = setInterval(() => {
      if (!this.isRunning) {
        if (this.meetingTimer) clearInterval(this.meetingTimer);
        this.meetingTimer = null;
        return;
      }
      this.evaluateMeetingState();
    }, MEETING_POLL_MS);
  }

  private async applyMeetingState(): Promise<void> {
    if (this.isApplyingMeetingState) return;
    this.isApplyingMeetingState = true;
    try {
      while (this.appliedMeetingSuspended !== this.shouldBeSuspended) {
        const session = this.session;
        if (this.activeKind !== 'session' || !session) return;
        if (this.phaseValue.kind !== 'listening' && this.phaseValue.kind !== 'suspended') return;
        const target = this.shouldBeSuspended;
        if (target) {
          session.send({ type: 'suspend', reason: this.suspendReason });
          await this.deps.engine.stop();
          this.setPhase({ kind: 'suspended', message: this.suspendMessage });
        } else {
          try {
            await this.deps.engine.start();
          } catch (error) {
            await this.teardownTransport();
            this.fail(voiceModeFailureText(error));
            return;
          }
          session.send({ type: 'resume' });
          this.setPhase({ kind: 'listening' });
        }
        this.appliedMeetingSuspended = target;
      }
      // Muting during a meeting pause, or the meeting ending while muted, changes why the session is suspended without changing whether it is.
      if (this.appliedMeetingSuspended && this.phaseValue.kind === 'suspended' && this.phaseValue.message !== this.suspendMessage) {
        this.setPhase({ kind: 'suspended', message: this.suspendMessage });
      }
    } finally {
      this.isApplyingMeetingState = false;
    }
  }

  private setPhase(phase: VoiceModePhase): void {
    this.phaseValue = phase;
    this.emitChange();
  }

  private emitChange(): void {
    for (const listener of this.changeListeners) listener();
  }
}
