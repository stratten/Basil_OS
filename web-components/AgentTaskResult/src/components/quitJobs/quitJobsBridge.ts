import { applyHostFonts, applyHostTheme } from '@shared/theme/webTheme';

export type QuitJobsTheme = Parameters<typeof applyHostTheme>[0];
export type QuitJobsFonts = Parameters<typeof applyHostFonts>[0];

/** What the host sends once the page has loaded. */
export interface QuitJobsInit {
  /** The backend's HTTP port. */
  port?: number;
  /** The backend's event socket, which publishes each job's new output while the window is open. */
  wsUrl?: string;
  theme?: QuitJobsTheme;
  fonts?: QuitJobsFonts;
}

export type QuitJobsHostMessage =
  | { type: 'quitJobsReady' }
  | { type: 'quitJobsResolved' }
  | { type: 'quitJobsCanceled' };

interface QuitJobsHostWindow {
  basilQuitJobs?: {
    init: (config: QuitJobsInit) => void;
    onThemeChanged: (theme: QuitJobsTheme, fonts: QuitJobsFonts) => void;
  };
  webkit?: { messageHandlers?: { agentTaskBridge?: { postMessage: (message: unknown) => void } } };
}

let initHandler: ((config: QuitJobsInit) => void) | null = null;
let pendingInit: QuitJobsInit | null = null;

/** Exposes `window.basilQuitJobs` for the host. Call once, before the app renders. The host may call `init` before the app has registered, so the latest config is held until it does. */
export function installQuitJobsBridge(): void {
  const host = window as unknown as QuitJobsHostWindow;
  host.basilQuitJobs = {
    init: config => {
      applyHostTheme(config.theme);
      applyHostFonts(config.fonts);
      if (initHandler) initHandler(config);
      else pendingInit = config;
    },
    onThemeChanged: (theme, fonts) => {
      applyHostTheme(theme);
      applyHostFonts(fonts);
    },
  };
}

/** Receives each init from the host. A config that arrived earlier is delivered at once. The returned function unregisters, and only while this handler is still the registered one. */
export function registerQuitJobsInitHandler(handler: (config: QuitJobsInit) => void): () => void {
  initHandler = handler;
  if (pendingInit) {
    const config = pendingInit;
    pendingInit = null;
    handler(config);
  }
  return () => {
    if (initHandler === handler) initHandler = null;
  };
}

export function postToQuitJobsHost(message: QuitJobsHostMessage): void {
  (window as unknown as QuitJobsHostWindow).webkit?.messageHandlers?.agentTaskBridge?.postMessage(message);
}

export function resetQuitJobsBridgeForTests(): void {
  initHandler = null;
  pendingInit = null;
}
