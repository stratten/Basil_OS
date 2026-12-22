import { BrowserWindow, screen } from 'electron';
import type { BackendApiClient } from '../backend/backendApiClient';
import { HOTKEY_ROW_CATALOG } from '../hotkeys/hotkeySync';
import { defaultHotkeyConflictPayloads, type HotkeySystemState } from '../hotkeys/hotkeyConflicts';
import type { WindowManager } from '../windows/windowManager';
import { clampRectToWorkArea, verticallyGrownBounds } from '../../shared/windowCollapseGeometry';
import { allRequiredPermissionsGranted, isSetupPermissionKind, permissionStatusScript, readSetupPermissionStatus, requestSetupPermission, type HelperForward } from './setupPermissions';
import { SetupTaskPane } from './setupTaskPane';
import type { SetupAssistantHostDeps } from './setupAssistantHost';

export const SETUP_WINDOW_ID = 'setupAssistant';
export const PERMISSIONS_WINDOW_ID = 'permissions';
/** How much of the screen's usable height the window takes on the "Working Together" step. */
const CONVERSATION_SCREEN_HEIGHT_FRACTION = 0.9;

export interface PermissionsWindowOptions {
  autoPresented: boolean;
  continueToSetupAssistant: boolean;
  isReturningUserCheck: boolean;
}

export type SetupLaunchRoute = 'nothing' | 'permissionsCheckOnly' | 'primarySetupFlow';

/** `SetupAssistantLaunchRouting.route`: a skipped setup comes back through the resume toast and Settings, so a launch only checks permissions. */
export function setupLaunchRoute(backendHasCompletedOnboarding: boolean | null, pendingSetupAssistant: boolean): SetupLaunchRoute {
  if (backendHasCompletedOnboarding === true) return 'nothing';
  if (pendingSetupAssistant) return 'permissionsCheckOnly';
  return 'primarySetupFlow';
}

export function permissionsWindowTitle(options: PermissionsWindowOptions): string {
  if (options.isReturningUserCheck) return 'Welcome Back';
  return options.autoPresented ? 'Basil Permissions Required' : 'Basil Permissions Setup';
}

export interface SetupFlowDeps {
  windowManager: WindowManager;
  api: BackendApiClient;
  forward: HelperForward;
  apiBaseUrl(): string;
  appearance(): { theme: unknown; fonts: unknown };
  readHotkeySystemState(): Promise<HotkeySystemState>;
  relaunch(): void;
  focusApp(): void;
  /** `AgentTaskResultPresentationRouter.installNewAgent`: the floating task window. */
  installNewAgent(agentTaskId: string, initialAgentTask: string): void;
  registerInEmbeddedTaskView(viewId: string, agentTaskId: string, referencePaths: string[]): void;
  /** `BasilRuntimeProfile.skipsFirstRunPermissionGate`: a fixture validation session goes straight to the assistant. */
  skipsFirstRunPermissionGate?: boolean;
}

/** Port of `AppDelegate_SetupAssistant`: the setup and permissions windows, the first-run permission gate, and the setup task pane. */
export class SetupFlow {
  readonly taskPane: SetupTaskPane;
  private shortcutConflicts: Record<string, unknown>[] = [];
  private permissionsOptions: PermissionsWindowOptions = { autoPresented: false, continueToSetupAssistant: false, isReturningUserCheck: false };

  constructor(private readonly deps: SetupFlowDeps) {
    const wm = deps.windowManager;
    this.taskPane = new SetupTaskPane({
      window: () => wm.browserWindowFor(SETUP_WINDOW_ID),
      contents: () => wm.webContentsFor(SETUP_WINDOW_ID),
      workAreaFor: (frame) => screen.getDisplayMatching(frame).workArea,
      embed: (insets) => wm.embedView(SETUP_WINDOW_ID, 'agentTaskResult', insets, { agentTaskEmbedded: 'true' }),
      removeEmbedded: (viewId) => wm.removeEmbeddedView(viewId),
      setEmbeddedVisible: (viewId, visible) => wm.setEmbeddedViewVisible(viewId, visible),
      setEmbeddedCornerRadius: (viewId, radius) => wm.setEmbeddedViewCornerRadius(viewId, radius),
      register: (viewId, agentTaskId, referencePaths) => deps.registerInEmbeddedTaskView(viewId, agentTaskId, referencePaths),
    });
  }

  /** The `basilSetupAssistantConfig` user script each page reads at document start. */
  pageConfig(windowKind: string): { global: string; value: Record<string, unknown> } | null {
    if (windowKind !== SETUP_WINDOW_ID && windowKind !== PERMISSIONS_WINDOW_ID) return null;
    const { theme, fonts } = this.deps.appearance();
    const value: Record<string, unknown> = { apiBaseUrl: this.deps.apiBaseUrl(), theme, fonts };
    if (windowKind === SETUP_WINDOW_ID) value.systemShortcutConflicts = this.shortcutConflicts;
    else value.isReturningUserCheck = this.permissionsOptions.isReturningUserCheck;
    return { global: 'basilSetupAssistantConfig', value };
  }

  /** `presentPrimarySetupAssistantFlow`: first run asks for permissions before setup, so the assistant never starts on a Mac that cannot hear, see, or control anything. */
  async presentPrimaryFlow(): Promise<void> {
    if (this.deps.skipsFirstRunPermissionGate) return this.presentAssistant();
    const status = await readSetupPermissionStatus(this.deps.forward);
    if (allRequiredPermissionsGranted(status)) await this.presentAssistant();
    else this.presentPermissions({ autoPresented: false, continueToSetupAssistant: true, isReturningUserCheck: false });
  }

  async presentAssistant(): Promise<void> {
    const wm = this.deps.windowManager;
    if (wm.browserWindowFor(SETUP_WINDOW_ID)) {
      wm.applyVerb(SETUP_WINDOW_ID, 'show');
      return;
    }
    this.shortcutConflicts = defaultHotkeyConflictPayloads(HOTKEY_ROW_CATALOG, await this.deps.readHotkeySystemState().catch(() => ({ symbolicHotKeys: null, siriPreferences: null, functionKeysAreStandard: false, macOSMajorVersion: 0 })));
    const record = wm.openOrFocus(SETUP_WINDOW_ID);
    record.browserWindow.setTitle('Basil Setup Assistant');
    this.centerOnActiveScreen(record.browserWindow);
    this.deps.focusApp();
  }

  presentPermissions(options: PermissionsWindowOptions): void {
    const wm = this.deps.windowManager;
    if (wm.browserWindowFor(PERMISSIONS_WINDOW_ID)) {
      wm.applyVerb(PERMISSIONS_WINDOW_ID, 'show');
      return;
    }
    this.permissionsOptions = options;
    const record = wm.openOrFocus(PERMISSIONS_WINDOW_ID);
    record.browserWindow.setTitle(permissionsWindowTitle(options));
    this.centerOnActiveScreen(record.browserWindow);
    this.deps.focusApp();
  }

  /** `presentSetupPermissionsWindowIfRequired`: a returning person whose grants went missing is asked again. */
  async presentPermissionsIfRequired(): Promise<void> {
    if (allRequiredPermissionsGranted(await readSetupPermissionStatus(this.deps.forward))) return;
    this.presentPermissions({ autoPresented: true, continueToSetupAssistant: false, isReturningUserCheck: true });
  }

  /** `evaluateOnboardingStatus`: setup opens for a new person unless completion is confirmed. Better to surface setup twice than never. */
  async evaluateOnboarding(localSaysCompleted: boolean, waitForBackend: () => Promise<boolean>, presentResumeToast: () => void): Promise<void> {
    if (localSaysCompleted) {
      await this.presentPermissionsIfRequired();
      return;
    }
    if (!(await waitForBackend())) {
      await this.presentPrimaryFlow();
      return;
    }
    let completed: boolean | null;
    try {
      const response = await this.deps.api.getJson<{ settings?: { has_completed_onboarding?: unknown } }>('/settings/general');
      const value = response?.settings?.has_completed_onboarding;
      completed = typeof value === 'boolean' ? value : null;
    } catch {
      await this.presentPrimaryFlow();
      return;
    }
    const pending = completed === true ? false : (await this.loadPendingState()).pendingSetupAssistant;
    switch (setupLaunchRoute(completed, pending)) {
      case 'nothing':
        return;
      case 'permissionsCheckOnly':
        await this.presentPermissionsIfRequired();
        presentResumeToast();
        return;
      case 'primarySetupFlow':
        await this.presentPrimaryFlow();
    }
  }

  /** `SetupAssistantPendingStateModel.loadFromBackend`, with its four second timeout. */
  async loadPendingState(): Promise<{ pendingSetupAssistant: boolean; reminderDismissed: boolean }> {
    try {
      const response = await this.deps.api.getJson<{ state?: { pending_setup_assistant?: unknown; reminder_dismissed?: unknown } }>('/setup-assistant/state', 4_000);
      return { pendingSetupAssistant: response?.state?.pending_setup_assistant === true, reminderDismissed: response?.state?.reminder_dismissed === true };
    } catch {
      return { pendingSetupAssistant: false, reminderDismissed: false };
    }
  }

  /** The window actions both setup pages ask for. */
  windowActions(): SetupAssistantHostDeps['windowActions'] {
    const wm = this.deps.windowManager;
    return {
      restart: () => this.deps.relaunch(),
      close: (windowId) => wm.applyVerb(windowId, 'close'),
      minimize: (windowId) => wm.minimizeWindow(windowId),
      collapse: (windowId) => {
        if (windowId === SETUP_WINDOW_ID) void this.taskPane.windowCollapseChanged(true);
        wm.applyVerb(windowId, 'collapse');
      },
      expand: (windowId) => {
        wm.applyVerb(windowId, 'expand');
        if (windowId === SETUP_WINDOW_ID) void this.taskPane.windowCollapseChanged(false);
      },
      growForConversation: (windowId) => this.growForConversation(windowId),
      closeTaskPane: (windowId) => {
        if (windowId === SETUP_WINDOW_ID) void this.taskPane.hide();
      },
      continueFromPermissions: () => void this.continueFromPermissions(),
      requestPermissionStatus: (windowId) => void this.dispatchPermissionStatus(windowId),
      requestPermission: (windowId, kind) => {
        if (!isSetupPermissionKind(kind)) {
          // eslint-disable-next-line no-console
          console.warn(`[SetupPermissions] Unknown permission request kind: ${String(kind)}`);
          return;
        }
        void requestSetupPermission(kind, this.deps.forward, () => void this.dispatchPermissionStatus(windowId));
      },
    };
  }

  /** `installNewAgentFromSetup`: the task opens in the setup pane, or in the floating task window when the pane cannot open. */
  async showLaunchedTask(windowId: string, agentTaskId: string, prompt: string): Promise<void> {
    if (windowId === SETUP_WINDOW_ID && (await this.taskPane.show(agentTaskId))) return;
    this.deps.installNewAgent(agentTaskId, prompt);
  }

  /** The helper's `permissions.changed`, which is how the microphone answer arrives. */
  permissionsChanged(): void {
    if (this.deps.windowManager.browserWindowFor(PERMISSIONS_WINDOW_ID)) void this.dispatchPermissionStatus(PERMISSIONS_WINDOW_ID);
  }

  /** `refreshAppearance`: the page keeps its config current and repaints from the event. */
  refreshAppearance(): void {
    const { theme, fonts } = this.deps.appearance();
    const json = JSON.stringify({ theme, fonts });
    const script = `window.basilSetupAssistantConfig = { ...(window.basilSetupAssistantConfig || {}), theme: ${json}.theme, fonts: ${json}.fonts }; window.dispatchEvent(new CustomEvent('setupAssistantThemeChanged', { detail: ${json} }));`;
    for (const windowId of [SETUP_WINDOW_ID, PERMISSIONS_WINDOW_ID]) {
      const contents = this.deps.windowManager.webContentsFor(windowId);
      if (contents && !contents.isDestroyed()) void contents.executeJavaScript(script, true).catch(() => undefined);
    }
  }

  pageLoaded(windowId: string): void {
    if (windowId === SETUP_WINDOW_ID) void this.taskPane.pageReloaded();
  }

  windowClosed(windowId: string): void {
    if (windowId === SETUP_WINDOW_ID) this.taskPane.tearDown();
  }

  private async dispatchPermissionStatus(windowId: string): Promise<void> {
    const status = await readSetupPermissionStatus(this.deps.forward);
    const contents = this.deps.windowManager.webContentsFor(windowId);
    if (contents && !contents.isDestroyed()) await contents.executeJavaScript(permissionStatusScript(status), true).catch(() => undefined);
  }

  /** `onContinueRequested`: re-checks, and only an all-granted Mac moves on. */
  private async continueFromPermissions(): Promise<void> {
    const status = await readSetupPermissionStatus(this.deps.forward);
    if (!allRequiredPermissionsGranted(status)) {
      this.presentPermissions(this.permissionsOptions);
      return;
    }
    const continueToSetup = this.permissionsOptions.continueToSetupAssistant;
    this.deps.windowManager.applyVerb(PERMISSIONS_WINDOW_ID, 'close');
    if (continueToSetup) await this.presentAssistant();
  }

  private growForConversation(windowId: string): void {
    const wm = this.deps.windowManager;
    const win = wm.browserWindowFor(windowId);
    if (!win || wm.isCollapsed(windowId)) return;
    const current = win.getBounds();
    const workArea = screen.getDisplayMatching(current).workArea;
    const grown = verticallyGrownBounds(current, workArea.height * CONVERSATION_SCREEN_HEIGHT_FRACTION, workArea);
    if (grown !== current) win.setBounds(grown, true);
  }

  /** `WindowChromeCollapse.centeredFrame` on the screen of the window the person is using. */
  private centerOnActiveScreen(win: BrowserWindow): void {
    const focused = BrowserWindow.getFocusedWindow();
    const display = focused && focused !== win ? screen.getDisplayMatching(focused.getBounds()) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const { width, height } = win.getBounds();
    const area = display.workArea;
    win.setBounds(clampRectToWorkArea({ x: area.x + (area.width - width) / 2, y: area.y + (area.height - height) / 2, width, height }, area));
  }
}
