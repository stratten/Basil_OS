import type { BackendApiClient } from '../backend/backendApiClient';
import type { HostFirstInit } from '../bridge/hostFirstInit';
import type { WindowManager } from '../windows/windowManager';

const QUIT_WINDOW_ID = 'backgroundJobQuit';

export interface BackgroundJobQuitGateDeps {
  api: BackendApiClient;
  windowManager: WindowManager;
  hostFirst: HostFirstInit;
  getInitConfig: () => { port: number; wsUrl: string; theme: unknown; fonts: unknown };
}

/**
 * Port of `BackgroundJobQuitGate` + `BackgroundJobQuitWindowHost`: before Basil quits, if the person has not chosen to always stop background jobs and some are running, the Quit window asks whether they keep running. The page records the choice with the backend itself and answers `quitJobsResolved` (quit) or `quitJobsCanceled` (stay).
 */
export class BackgroundJobQuitGate {
  private hasResolved = false;
  private waiting: Array<(proceed: boolean) => void> = [];
  private windowOpen = false;
  private resolving = false;

  constructor(private readonly deps: BackgroundJobQuitGateDeps) {
    deps.windowManager.onPageLoaded((windowId) => {
      if (windowId === QUIT_WINDOW_ID) {
        deps.hostFirst.start(windowId, 'window.basilQuitJobs.init', () => [deps.getInitConfig()]);
      }
    });
    deps.windowManager.onWindowsChanged(() => {
      if (this.windowOpen && !deps.windowManager.getRecord(QUIT_WINDOW_ID)) {
        // Closing the window without choosing backs out of the quit, as `complete(proceed: false)` does.
        this.finish(false);
      }
    });
  }

  /** `shouldPrompt`: not already cleared this launch, and Settings does not say to always stop background jobs. */
  async shouldPrompt(): Promise<boolean> {
    if (this.hasResolved) return false;
    try {
      const response = await this.deps.api.getJson<{ settings?: { stop_background_jobs_on_quit?: unknown } }>('/settings/agent-task', 3000);
      return response.settings?.stop_background_jobs_on_quit !== true;
    } catch {
      return true;
    }
  }

  /** Resolves true when quitting may proceed and false when the person backed out. A second call while one is open joins it. */
  resolve(): Promise<boolean> {
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      if (this.windowOpen) {
        this.deps.windowManager.applyVerb(QUIT_WINDOW_ID, 'show');
        return;
      }
      if (this.resolving) return;
      this.resolving = true;
      void (async () => {
        if (!(await this.shouldPrompt())) {
          this.finish(true);
          return;
        }
        const count = await this.runningJobCount();
        if (count === 0) {
          this.finish(true);
          return;
        }
        this.windowOpen = true;
        this.deps.windowManager.openOrFocus(QUIT_WINDOW_ID);
      })();
    });
  }

  /** Messages from the Quit page, which posts on `agentTaskBridge`. Returns true when handled. */
  handleIntent(windowId: string, body: Record<string, unknown>): boolean {
    if (windowId !== QUIT_WINDOW_ID) return false;
    switch (body.type) {
      case 'quitJobsReady':
        this.deps.hostFirst.stop(windowId);
        return true;
      case 'quitJobsResolved':
        this.complete(true);
        return true;
      case 'quitJobsCanceled':
        this.complete(false);
        return true;
      default:
        return false;
    }
  }

  private complete(proceed: boolean): void {
    this.finish(proceed);
    this.deps.windowManager.applyVerb(QUIT_WINDOW_ID, 'close');
  }

  private finish(proceed: boolean): void {
    if (proceed) this.hasResolved = true;
    this.windowOpen = false;
    this.resolving = false;
    const callbacks = this.waiting;
    this.waiting = [];
    for (const callback of callbacks) callback(proceed);
  }

  /** Zero when the backend cannot be reached: a backend that is down has nothing to keep. */
  private async runningJobCount(): Promise<number> {
    try {
      const response = await this.deps.api.getJson<{ jobs?: unknown[] }>('/api/v1/agent-tasks/background-jobs/running', 3000);
      return Array.isArray(response.jobs) ? response.jobs.length : 0;
    } catch {
      return 0;
    }
  }
}
