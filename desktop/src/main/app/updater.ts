import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';

export interface UpdaterStatus {
  state: 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error';
  version?: string;
  percent?: number;
  message?: string;
}

export interface UpdaterCallbacks {
  onStatus?: (status: UpdaterStatus) => void;
}

/**
 * Coordinates auto-updates via electron-updater across macOS (latest-mac.yml),
 * Windows (latest.yml), and Linux AppImage (latest-linux.yml).
 */
export class BasilAutoUpdater {
  private initialized = false;

  constructor(private readonly callbacks: UpdaterCallbacks = {}) {}

  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('checking-for-update', () => {
      this.callbacks.onStatus?.({ state: 'checking' });
    });
    autoUpdater.on('update-available', (info: UpdateInfo) => {
      this.callbacks.onStatus?.({ state: 'available', version: info.version });
    });
    autoUpdater.on('update-not-available', () => {
      this.callbacks.onStatus?.({ state: 'not-available' });
    });
    autoUpdater.on('download-progress', (progress: ProgressInfo) => {
      this.callbacks.onStatus?.({ state: 'downloading', percent: Math.round(progress.percent) });
    });
    autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
      this.callbacks.onStatus?.({ state: 'downloaded', version: info.version });
    });
    autoUpdater.on('error', (err: Error) => {
      this.callbacks.onStatus?.({ state: 'error', message: err.message });
    });
  }

  async checkForUpdates(): Promise<void> {
    this.init();
    await autoUpdater.checkForUpdates();
  }

  async downloadUpdate(): Promise<void> {
    this.init();
    await autoUpdater.downloadUpdate();
  }

  quitAndInstall(): void {
    autoUpdater.quitAndInstall();
  }
}
