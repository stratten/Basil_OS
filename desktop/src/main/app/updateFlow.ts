import type { UpdaterStatus } from './updater';

/** The updater operations the flow drives. `BasilAutoUpdater` satisfies it. */
export interface UpdateDriver {
  checkForUpdates(): Promise<void>;
  downloadUpdate(): Promise<void>;
  quitAndInstall(): void;
}

/** What the person sees. Each prompt resolves to true when they accept. */
export interface UpdatePromptUi {
  offerDownload(version: string): Promise<boolean>;
  offerRestart(version: string): Promise<boolean>;
  tellUpToDate(): Promise<void>;
  tellError(message: string): Promise<void>;
  /** A percentage while a download runs, then null when it ends. */
  showProgress(percent: number | null): void;
}

type Phase = 'idle' | 'checking' | 'prompting' | 'downloading' | 'restartPending';

/**
 * The user-facing update sequence: check, offer, download, offer a restart.
 *
 * electron-updater only emits events, so without this nothing ever downloads or installs an update. A manual check reports every outcome; an automatic check stays silent unless an update exists, so being offline or having no newer release never interrupts anyone. The update is also installed when Basil quits after a restart was declined, because the updater is configured with `autoInstallOnAppQuit`.
 */
export class UpdateFlow {
  private phase: Phase = 'idle';
  private manual = false;
  private downloadedVersion: string | null = null;

  constructor(
    private readonly driver: UpdateDriver,
    private readonly ui: UpdatePromptUi,
  ) {}

  /** Starts a check. A check already in progress is left alone; a downloaded update is offered again. */
  async check(manual: boolean): Promise<void> {
    if (this.phase === 'restartPending' && this.downloadedVersion) {
      if (manual) await this.offerRestart(this.downloadedVersion);
      return;
    }
    if (this.phase !== 'idle') return;
    this.phase = 'checking';
    this.manual = manual;
    try {
      await this.driver.checkForUpdates();
    } catch {
      // electron-updater emits the same failure as an 'error' status, which is where it is reported.
    }
    // The updater emits its result before this promise settles, so a phase still at 'checking' means it was inactive (an unpackaged run) and emitted nothing.
    if (this.phase === 'checking') this.phase = 'idle';
  }

  /** Receives every status the updater emits. */
  handleStatus(status: UpdaterStatus): void {
    switch (status.state) {
      case 'available':
        void this.onAvailable(status.version ?? '');
        break;
      case 'not-available':
        void this.onNotAvailable();
        break;
      case 'downloading':
        if (typeof status.percent === 'number') this.ui.showProgress(status.percent);
        break;
      case 'downloaded':
        this.ui.showProgress(null);
        void this.offerRestart(status.version ?? this.downloadedVersion ?? '');
        break;
      case 'error':
        void this.onError(status.message ?? 'The update failed.');
        break;
      case 'checking':
        break;
    }
  }

  private async onAvailable(version: string): Promise<void> {
    if (this.phase !== 'checking') return;
    this.phase = 'prompting';
    if (!(await this.ui.offerDownload(version))) {
      this.phase = 'idle';
      return;
    }
    this.phase = 'downloading';
    this.ui.showProgress(0);
    try {
      await this.driver.downloadUpdate();
    } catch {
      // The same failure arrives as an 'error' status.
    }
  }

  private async onNotAvailable(): Promise<void> {
    if (this.phase !== 'checking') return;
    const wasManual = this.manual;
    this.phase = 'idle';
    if (wasManual) await this.ui.tellUpToDate();
  }

  private async offerRestart(version: string): Promise<void> {
    this.downloadedVersion = version;
    this.phase = 'restartPending';
    if (await this.ui.offerRestart(version)) this.driver.quitAndInstall();
  }

  private async onError(message: string): Promise<void> {
    const wasDownloading = this.phase === 'downloading';
    const wasManual = this.manual;
    if (this.phase === 'checking' || this.phase === 'downloading') this.phase = 'idle';
    if (wasDownloading) this.ui.showProgress(null);
    if (wasManual || wasDownloading) await this.ui.tellError(message);
  }
}
