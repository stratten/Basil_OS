export type StartFailureChoice = 'showLog' | 'quit' | 'dismiss';

export interface StartFailureDialog {
  /** Shows the failure and resolves with the button the person chose. `logPath` is null when there is no log to show. */
  show(options: { reason: string; logPath: string | null }): Promise<StartFailureChoice>;
}

export interface StartFailurePresenterDeps {
  dialog: StartFailureDialog;
  /** The backend log that the launch and the backend write what went wrong to, or null when it does not exist yet. */
  existingLogPath: () => string | null;
  revealLog: (logPath: string) => void;
  quit: () => void;
  log?: (message: string) => void;
  now?: () => number;
}

/** Two things can notice the same failure, such as the backend exiting and the splash seeing its report say it failed, so a second request this soon after the first is ignored. */
export const START_FAILURE_REPEAT_SUPPRESSION_MS = 120_000;

/**
 * Port of `BackendStartFailurePresenter`: tells the person, in a dialog, that the backend did not start, why, and where the log is.
 *
 * Only one dialog is open at a time, and a second request within `START_FAILURE_REPEAT_SUPPRESSION_MS` of the first is ignored.
 */
export class BackendStartFailurePresenter {
  private isPresenting = false;
  private lastPresentedAt: number | null = null;

  constructor(private readonly deps: StartFailurePresenterDeps) {}

  shouldPresent(now: number): boolean {
    if (this.isPresenting) return false;
    return this.lastPresentedAt === null || now - this.lastPresentedAt >= START_FAILURE_REPEAT_SUPPRESSION_MS;
  }

  async present(reason: string): Promise<void> {
    const now = (this.deps.now ?? Date.now)();
    if (!this.shouldPresent(now)) return;
    this.isPresenting = true;
    this.lastPresentedAt = now;
    try {
      this.deps.log?.(`The backend did not start: ${reason}`);
      const logPath = this.deps.existingLogPath();
      const choice = await this.deps.dialog.show({ reason, logPath });
      if (choice === 'showLog' && logPath) this.deps.revealLog(logPath);
      else if (choice === 'quit') this.deps.quit();
    } finally {
      this.isPresenting = false;
    }
  }
}
