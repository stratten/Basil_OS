import type { BackendApiClient } from '../backend/backendApiClient';
import type { ProfileEditorWindowManager } from './profileEditorHost';

export interface ReconciliationWorkspaceHostDeps {
  api: Pick<BackendApiClient, 'postJson'>;
  windowManager: ProfileEditorWindowManager;
  startHostFirstInit: (windowId: string, globalPath: string, build: () => unknown[]) => void;
  stopHostFirstInit: (windowId: string) => void;
  getPort: () => number;
  getTheme: () => unknown;
  getFonts: () => unknown;
}

/** Port of `ReconciliationWorkspaceLauncher` and its window: one workspace at a time; closing it discards the backend session, which releases the skill-capture freeze, and tells Settings. */
export class ReconciliationWorkspaceHost {
  private windowId: string | null = null;
  private onClose: (() => void) | null = null;

  constructor(private readonly deps: ReconciliationWorkspaceHostDeps) {
    deps.windowManager.onPageLoaded((windowId) => {
      if (windowId === this.windowId) deps.startHostFirstInit(windowId, 'window.basilReconciliation.onInit', () => [this.config()]);
    });
    deps.windowManager.onPresentationClosed((windowId) => {
      if (windowId === this.windowId) this.finish();
    });
  }

  get isOpen(): boolean {
    return this.windowId !== null;
  }

  private config(): Record<string, unknown> {
    const port = this.deps.getPort();
    return { apiBaseUrl: `http://127.0.0.1:${port}`, wsUrl: `ws://127.0.0.1:${port}/ws`, port, theme: this.deps.getTheme(), fonts: this.deps.getFonts() };
  }

  open(onClose: () => void): void {
    if (this.windowId) {
      this.focusOrReopen();
      return;
    }
    const record = this.deps.windowManager.openOrFocus('skillReconciliation');
    record.browserWindow.setTitle('Skill Reconciliation');
    this.windowId = record.windowId;
    this.onClose = onClose;
  }

  /** The Settings "Show Workspace" button; nothing to show once the window has closed. */
  focusOrReopen(): void {
    if (this.windowId) this.deps.windowManager.applyVerb(this.windowId, 'show');
  }

  refreshAppearance(): void {
    if (!this.windowId) return;
    this.deps.windowManager.callWindowGlobal(this.windowId, 'window.basilReconciliation.onThemeChanged', [this.deps.getTheme(), this.deps.getFonts()]);
  }

  private finish(): void {
    const windowId = this.windowId;
    const onClose = this.onClose;
    if (!windowId) return;
    this.windowId = null;
    this.onClose = null;
    this.deps.stopHostFirstInit(windowId);
    void this.deps.api.postJson('/memory/reconciliation/session/discard').catch(() => {});
    onClose?.();
  }
}
