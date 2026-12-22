import type { WindowManager } from '../windows/windowManager';
import {
  MICROPHONE_DENIED_MESSAGE,
  VoiceEngineError,
  type VoiceAudioEngineHandlers,
  type VoiceAudioEngineLike,
  type VoiceModeCoordinator,
  type VoiceRouteOverride,
} from './voiceModeCoordinator';

export const VOICE_ROUTE_OVERRIDE_KEY = 'voiceMode.outputRouteOverride';
const ROUTE_OVERRIDES = new Set<VoiceRouteOverride>(['automatic', 'headphones', 'speaker']);
const PANEL_PROTOCOL_VERSION = 1;

export function parseRouteOverride(value: unknown): VoiceRouteOverride | null {
  return typeof value === 'string' && ROUTE_OVERRIDES.has(value as VoiceRouteOverride) ? (value as VoiceRouteOverride) : null;
}

export interface HelperVoiceEngineDeps {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  microphonePermission(): string;
  requestMicrophoneAccess(): Promise<boolean>;
  log(message: string): void;
}

/** The helper's Voice Mode audio engine: `voice.*` RPCs out, `voice.*` notifications back. */
export class HelperVoiceAudioEngine implements VoiceAudioEngineLike {
  private running = false;
  private handlers: VoiceAudioEngineHandlers | null = null;
  private levelHandler: ((level: number) => void) | null = null;

  constructor(private readonly deps: HelperVoiceEngineDeps) {}

  get isRunning(): boolean {
    return this.running;
  }

  setHandlers(handlers: VoiceAudioEngineHandlers | null): void {
    this.handlers = handlers;
  }

  setLevelHandler(handler: (level: number) => void): void {
    this.levelHandler = handler;
  }

  async start(): Promise<void> {
    if (this.running) return;
    const permission = this.deps.microphonePermission();
    if (permission === 'not-determined') {
      if (!(await this.deps.requestMicrophoneAccess())) throw new VoiceEngineError(MICROPHONE_DENIED_MESSAGE);
    } else if (permission !== 'granted') {
      throw new VoiceEngineError(MICROPHONE_DENIED_MESSAGE);
    }
    let result: { warning?: unknown };
    try {
      result = ((await this.deps.request('voice.startEngine', {})) ?? {}) as { warning?: unknown };
    } catch (error) {
      throw new VoiceEngineError(error instanceof Error ? error.message : String(error));
    }
    if (typeof result.warning === 'string') this.deps.log(result.warning);
    this.running = true;
  }

  async stop(): Promise<number[]> {
    this.running = false;
    const result = ((await this.deps.request('voice.stopEngine', {}).catch(() => ({}))) ?? {}) as { pendingSpeechIds?: unknown };
    return Array.isArray(result.pendingSpeechIds) ? result.pendingSpeechIds.filter((id): id is number => typeof id === 'number') : [];
  }

  enqueuePlayback(speechId: number, pcm: Uint8Array): void {
    if (!this.running) return;
    void this.deps.request('voice.enqueuePlayback', { speechId, pcm: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64') }).catch(() => undefined);
  }

  speechEnded(speechId: number): void {
    void this.deps.request('voice.speechEnded', { speechId }).catch(() => undefined);
  }

  stopPlayback(): void {
    void this.deps.request('voice.stopPlayback', {}).catch(() => undefined);
  }

  /** Returns true when the notification belonged to Voice Mode. */
  handleNotification(method: string, params: Record<string, unknown> | undefined): boolean {
    switch (method) {
      case 'voice.frame':
        if (typeof params?.data === 'string') this.handlers?.onFrame(Buffer.from(params.data, 'base64'));
        return true;
      case 'voice.level':
        if (typeof params?.level === 'number' && Number.isFinite(params.level)) this.levelHandler?.(params.level);
        return true;
      case 'voice.playbackStarted':
        if (typeof params?.speechId === 'number') this.handlers?.onPlaybackStarted(params.speechId);
        return true;
      case 'voice.playbackIdle':
        if (typeof params?.speechId === 'number') this.handlers?.onPlaybackIdle(params.speechId);
        return true;
      case 'voice.configurationChanged':
        this.handlers?.onConfigurationChange();
        return true;
      default:
        return false;
    }
  }
}

export interface VoiceModeWindowDeps {
  windowManager: WindowManager;
  coordinator: VoiceModeCoordinator;
  getRouteOverride(): VoiceRouteOverride;
  setRouteOverride(value: VoiceRouteOverride): void;
  getTheme(): unknown;
  getFonts(): unknown;
  getPort(): number;
}

/** Hosts the React Voice Mode window's bridge, ported from `VoiceModeWindowController.swift`: mirrors the coordinator's state into the page and relays its commands. */
export class VoiceModeWindowHost {
  private readonly readyWindows = new Set<string>();
  private lastStateJson: string | null = null;
  private pushTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: VoiceModeWindowDeps) {
    deps.coordinator.onChange(() => this.schedulePush());
    deps.coordinator.onLevel((level) => this.sendMeter(level));
    deps.windowManager.onPresentationClosed((windowId) => {
      if (!this.readyWindows.delete(windowId)) return;
      if (this.readyWindows.size === 0) this.lastStateJson = null;
    });
  }

  stateSnapshot(): Record<string, unknown> {
    const { coordinator } = this.deps;
    const phase = coordinator.phase;
    const progress = coordinator.enrollmentProgress;
    return {
      phase: phase.kind,
      phaseDetail: phase.kind === 'suspended' || phase.kind === 'failed' ? phase.message : null,
      enrollment: progress ? { seconds: progress.seconds, targetSeconds: progress.targetSeconds, prompt: progress.prompt } : null,
      enrollmentResult: coordinator.lastEnrollmentResult,
      route: coordinator.outputRoute,
      routeOverride: this.deps.getRouteOverride(),
      muted: coordinator.isMuted,
    };
  }

  handleIntent(windowId: string, body: Record<string, unknown>): boolean {
    if (body.protocolVersion !== PANEL_PROTOCOL_VERSION) return true;
    const { coordinator, windowManager } = this.deps;
    switch (body.type) {
      case 'rendererReady': {
        const port = this.deps.getPort();
        this.lastStateJson = null;
        this.readyWindows.add(windowId);
        windowManager.callWindowGlobal(windowId, 'window.basilVoiceModePanel.onInit', [
          {
            theme: this.deps.getTheme(),
            fonts: this.deps.getFonts(),
            apiBaseUrl: `http://127.0.0.1:${port}`,
            wsUrl: `ws://127.0.0.1:${port}/ws`,
            state: this.stateSnapshot(),
          },
        ]);
        this.lastStateJson = JSON.stringify(this.stateSnapshot());
        return true;
      }
      case 'start':
        void coordinator.start();
        return true;
      case 'stop':
        void coordinator.stop();
        return true;
      case 'mute':
        coordinator.setMuted(true);
        return true;
      case 'unmute':
        coordinator.setMuted(false);
        return true;
      case 'startEnrollment':
        void coordinator.startEnrollment();
        return true;
      case 'setRouteOverride': {
        const value = parseRouteOverride(body.value);
        if (!value) return true;
        this.deps.setRouteOverride(value);
        coordinator.refreshOutputRoute();
        this.pushState();
        return true;
      }
      default:
        return false;
    }
  }

  refreshAppearance(): void {
    for (const windowId of this.readyWindows) {
      this.deps.windowManager.callWindowGlobal(windowId, 'window.basilVoiceModePanel.onThemeChanged', [{ theme: this.deps.getTheme(), fonts: this.deps.getFonts() }]);
    }
  }

  /** Coalesces a burst of coordinator changes into one push a frame later; the snapshot is sent only when it differs from the last one. */
  private schedulePush(): void {
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      this.pushState();
    }, 16);
  }

  private pushState(): void {
    if (this.readyWindows.size === 0) return;
    const json = JSON.stringify(this.stateSnapshot());
    if (json === this.lastStateJson) return;
    this.lastStateJson = json;
    const state: unknown = JSON.parse(json);
    for (const windowId of this.readyWindows) this.deps.windowManager.callWindowGlobal(windowId, 'window.basilVoiceModePanel.onState', [state]);
  }

  private sendMeter(level: number): void {
    if (!Number.isFinite(level)) return;
    const clamped = Math.max(0, Math.min(level, 1));
    for (const windowId of this.readyWindows) this.deps.windowManager.callWindowGlobal(windowId, 'window.basilVoiceModePanel.onMeter', [clamped]);
  }
}
