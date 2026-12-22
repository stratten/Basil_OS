import { app } from 'electron';

export interface QuitFlowDeps {
  /** `applicationShouldTerminate`: resolves true when the quit may proceed. Null before the coordinator exists. */
  quitGate: () => { resolve: () => Promise<boolean> } | null;
  stopVoiceMode: () => void;
  expectBackendExit: () => void;
  requestBackendShutdown: () => Promise<void>;
  teardown: () => void;
}

const BACKEND_SHUTDOWN_WAIT_MS = 2000;

/** Installs the quit sequence: the quit gate, then the backend shutdown request, then teardown. Returns whether a quit is under way. */
export function installQuitFlow(deps: QuitFlowDeps): { isQuitting: () => boolean } {
  let allowQuitNow = false;
  let backendShutdownRequested = false;
  app.on('before-quit', (event) => {
    // Running background jobs may need the person's say before anything is torn down.
    const gate = deps.quitGate();
    if (!allowQuitNow && gate) {
      event.preventDefault();
      void gate.resolve().then((proceed) => {
        if (!proceed) return;
        allowQuitNow = true;
        app.quit();
      });
      return;
    }
    allowQuitNow = true;
    // `applicationWillTerminate`: the backend is asked to shut itself down, which in a bundled build also ends background jobs that would outlive the app.
    if (!backendShutdownRequested) {
      backendShutdownRequested = true;
      event.preventDefault();
      deps.stopVoiceMode();
      deps.expectBackendExit();
      const requestShutdown = deps.requestBackendShutdown().catch(() => {
        // An unreachable backend has nothing left to shut down.
      });
      void Promise.race([requestShutdown, new Promise((resolve) => setTimeout(resolve, BACKEND_SHUTDOWN_WAIT_MS))]).then(() => app.quit());
      return;
    }
    deps.teardown();
  });
  return { isQuitting: () => allowQuitNow };
}
