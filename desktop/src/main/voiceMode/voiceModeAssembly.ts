import { execFile } from 'node:child_process';
import type { WindowManager } from '../windows/windowManager';
import { VoiceModeCoordinator, type VoiceModeStatus, type VoiceRouteOverride } from './voiceModeCoordinator';
import { HelperVoiceAudioEngine, parseRouteOverride, VOICE_ROUTE_OVERRIDE_KEY, VoiceModeWindowHost } from './voiceModeHost';
import type { VoiceOutputRoute, VoiceSocketLike } from './voiceModeSession';

export interface VoiceModeAssemblyDeps {
  windowManager: WindowManager;
  helperRequest(method: string, params: Record<string, unknown>): Promise<unknown>;
  getJson<T>(routePath: string): Promise<T>;
  putJson<T>(routePath: string, body: unknown): Promise<T>;
  getPort(): number;
  getHostToken(): string | null;
  defaults: { getString(key: string, fallback: string): string; set(key: string, value: unknown): void };
  isMeetingRecording(): boolean;
  isBackendConnected(): boolean;
  isQuitting(): boolean;
  microphonePermission(): string;
  requestMicrophoneAccess(): Promise<boolean>;
  getTheme(): unknown;
  getFonts(): unknown;
  log(message: string): void;
}

export interface VoiceModeBundle {
  engine: HelperVoiceAudioEngine;
  coordinator: VoiceModeCoordinator;
  window: VoiceModeWindowHost;
}

const EARCON_SOUNDS: Record<string, string> = { listening: 'Tink', done: 'Pop' };

/** `NSSound(named:)` for the three system sounds Voice Mode uses. */
function playSystemSound(name: string): void {
  const sound = EARCON_SOUNDS[name] ?? 'Basso';
  if (process.platform !== 'darwin') return;
  execFile('/usr/bin/afplay', [`/System/Library/Sounds/${sound}.aiff`], () => undefined);
}

export function createVoiceMode(deps: VoiceModeAssemblyDeps): VoiceModeBundle {
  const getRouteOverride = (): VoiceRouteOverride => parseRouteOverride(deps.defaults.getString(VOICE_ROUTE_OVERRIDE_KEY, 'automatic')) ?? 'automatic';
  const engine = new HelperVoiceAudioEngine({
    request: deps.helperRequest,
    microphonePermission: deps.microphonePermission,
    requestMicrophoneAccess: deps.requestMicrophoneAccess,
    log: deps.log,
  });
  const coordinator = new VoiceModeCoordinator({
    engine,
    createSocket: (url, protocols) => new WebSocket(url, protocols) as unknown as VoiceSocketLike,
    getPort: deps.getPort,
    getHostToken: deps.getHostToken,
    getStatus: () => deps.getJson<VoiceModeStatus>('/voice-mode/status'),
    updateSettings: (update) => deps.putJson('/voice-mode/settings', update),
    detectOutputRoute: async () => {
      if (process.platform !== 'darwin') return 'unknown';
      const result = (await deps.helperRequest('voice.outputRoute', {})) as { route?: unknown } | null;
      const route = result?.route;
      return route === 'headphones' || route === 'speaker' ? (route as VoiceOutputRoute) : 'unknown';
    },
    getRouteOverride,
    isMeetingRecording: deps.isMeetingRecording,
    microphonePermission: deps.microphonePermission,
    waitUntilBackendAvailable: async () => {
      while (!deps.isQuitting()) {
        if (deps.isBackendConnected()) return true;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      return false;
    },
    playEarcon: playSystemSound,
    log: deps.log,
  });
  const window = new VoiceModeWindowHost({
    windowManager: deps.windowManager,
    coordinator,
    getRouteOverride,
    setRouteOverride: (value) => deps.defaults.set(VOICE_ROUTE_OVERRIDE_KEY, value),
    getTheme: deps.getTheme,
    getFonts: deps.getFonts,
    getPort: deps.getPort,
  });
  return { engine, coordinator, window };
}
