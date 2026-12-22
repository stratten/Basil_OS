import { app, dialog, screen } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthService } from '../auth/authService';
import { registerPayload } from '../agentTaskResult/agentTaskHost';
import type { BackendApiClient } from '../backend/backendApiClient';
import type { BackendHotkeyBinding } from '../hotkeys/hotkeySync';
import { readHotkeySystemState } from '../hotkeys/hotkeySystemState';
import type { RendererInitCoordinator } from '../bridge/rendererInitCoordinator';
import type { BasilTrayController } from '../tray/trayController';
import type { WindowManager } from '../windows/windowManager';
import { SetupAssistantHost, type SetupAssistantSessionLauncher } from './setupAssistantHost';
import { PERMISSIONS_WINDOW_ID, SETUP_WINDOW_ID, SetupFlow } from './setupFlow';
import { RESUME_TOAST_WINDOW_ID, SetupResumeToast } from './setupResumeToast';
import type { HelperForward } from './setupPermissions';

export interface SetupBundleDeps {
  windowManager: WindowManager;
  api: BackendApiClient;
  auth: AuthService;
  forward: HelperForward;
  rendererInit: RendererInitCoordinator;
  trayController: BasilTrayController;
  getBackendPort(): string;
  openExternal(url: string): Promise<void>;
  reportProblem(source: string, detail: string | null, openReport: boolean): Promise<void>;
  assistantSessions(): SetupAssistantSessionLauncher | null;
  skipsFirstRunPermissionGate?: boolean;
  /** `BasilRuntimeProfile.suppressesAmbientBehavior`: the setup resume toast stays off. */
  suppressesResumeToast?: boolean;
}

export interface SetupBundle {
  host: SetupAssistantHost;
  flow: SetupFlow;
  toast: SetupResumeToast;
  handleMessage(windowId: string, handlerName: string, body: Record<string, unknown>): boolean;
  refreshAppearance(): void;
  permissionsChanged(): void;
  /** Launch: the first-run gate or the returning-person permission check, then the resume toast for a skipped setup. */
  evaluateOnboarding(localSaysCompleted: boolean, waitForBackend: () => Promise<boolean>): Promise<void>;
  /** `presentSetupAssistantResumeToastIfPending`, which a launch also runs on its own a few seconds in. */
  presentResumeToastIfPending(): Promise<void>;
}

/** `~/.config/basil/preferences.json`, which the backend writes; `general.has_completed_onboarding` means this Mac has finished setup. */
export function readLocalOnboardingCompleted(homeDirectory: string): boolean {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(homeDirectory, '.config', 'basil', 'preferences.json'), 'utf-8')) as { general?: { has_completed_onboarding?: unknown } };
    return parsed?.general?.has_completed_onboarding === true;
  } catch {
    return false;
  }
}

async function writeFileAtomically(filePath: string, data: Buffer): Promise<void> {
  const temporary = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.tmp`);
  await fs.promises.writeFile(temporary, data);
  try {
    await fs.promises.rename(temporary, filePath);
  } catch (error) {
    await fs.promises.rm(temporary, { force: true });
    throw error;
  }
}

export function createSetupBundle(deps: SetupBundleDeps): SetupBundle {
  const { windowManager: wm, rendererInit } = deps;
  const appearance = () => ({ theme: rendererInit.getTheme(), fonts: rendererInit.getFonts() });
  const systemState = () => readHotkeySystemState(deps.forward);

  const flow = new SetupFlow({
    windowManager: wm,
    api: deps.api,
    forward: deps.forward,
    apiBaseUrl: () => `http://127.0.0.1:${deps.getBackendPort() || '8000'}`,
    appearance,
    readHotkeySystemState: systemState,
    relaunch: () => {
      app.relaunch();
      app.quit();
    },
    focusApp: () => app.focus({ steal: true }),
    installNewAgent: (agentTaskId, initialAgentTask) => rendererInit.agentTasks.installNewAgent({ agentTaskId, initialAgentTask }),
    registerInEmbeddedTaskView: (viewId, agentTaskId, referencePaths) => wm.callWhenReady(viewId, 'window.basilAgentTask.onRegisterNewAgent', [registerPayload(agentTaskId, referencePaths)]),
    skipsFirstRunPermissionGate: deps.skipsFirstRunPermissionGate,
  });

  const host = new SetupAssistantHost({
    api: deps.api,
    auth: deps.auth,
    forward: deps.forward,
    openExternal: deps.openExternal,
    runWindowScript: (windowId, script) => wm.runWindowScript(windowId, script),
    reportProblem: deps.reportProblem,
    chooseSavePath: async (windowId, suggestedFilename) => {
      const parent = wm.browserWindowFor(windowId);
      const options: Electron.SaveDialogOptions = { defaultPath: path.join(app.getPath('documents'), suggestedFilename), filters: [{ name: 'PDF', extensions: ['pdf'] }] };
      const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
      return result.canceled || !result.filePath ? null : result.filePath;
    },
    writeFileAtomically,
    hotkeyRecorder: rendererInit.hotkeyRecorder,
    readHotkeySystemState: systemState,
    saveHotkeys: async (bindings: Record<string, BackendHotkeyBinding>) => {
      await deps.api.putJson('/settings/hotkeys', bindings);
      await rendererInit.syncHotkeysToHelper();
      await rendererInit.settingsHandlers.refreshHotkeySettings();
    },
    showLaunchedTask: (windowId, agentTaskId, prompt) => flow.showLaunchedTask(windowId, agentTaskId, prompt),
    assistantSessions: deps.assistantSessions,
    windowActions: flow.windowActions(),
  });

  const toast = new SetupResumeToast({
    windowManager: wm,
    appearance,
    trayBounds: () => deps.trayController.getBounds(),
    workAreaNear: (anchor) => (anchor ? screen.getDisplayMatching(anchor) : screen.getPrimaryDisplay()).workArea,
    onResume: () => void flow.presentAssistant(),
    dismissReminder: async () => {
      await deps.api.postJson('/setup-assistant/state/dismiss-reminder', {}, 4_000).catch(() => undefined);
    },
  });

  wm.onPageLoaded((windowId) => flow.pageLoaded(windowId));
  wm.onPresentationClosed((windowId) => {
    if (windowId !== SETUP_WINDOW_ID && windowId !== PERMISSIONS_WINDOW_ID) return;
    flow.windowClosed(windowId);
    host.windowClosed(windowId);
  });

  return {
    host,
    flow,
    toast,
    handleMessage(windowId, handlerName, body) {
      if (handlerName === 'setupAssistant' && (windowId === SETUP_WINDOW_ID || windowId === PERMISSIONS_WINDOW_ID)) {
        host.handleMessage(windowId, body);
        return true;
      }
      if (handlerName === 'setupAssistantResumeToastBridge' && windowId === RESUME_TOAST_WINDOW_ID) {
        toast.handleMessage(body);
        return true;
      }
      return false;
    },
    refreshAppearance() {
      flow.refreshAppearance();
      toast.refreshAppearance();
    },
    permissionsChanged: () => flow.permissionsChanged(),
    async evaluateOnboarding(localSaysCompleted, waitForBackend) {
      await flow.evaluateOnboarding(localSaysCompleted, waitForBackend, () => {
        if (deps.suppressesResumeToast) return;
        void flow.loadPendingState().then((state) => toast.presentIfPending(state));
      });
    },
    async presentResumeToastIfPending() {
      if (deps.suppressesResumeToast) return;
      toast.presentIfPending(await flow.loadPendingState());
    },
  };
}