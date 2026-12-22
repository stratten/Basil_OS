import { app, clipboard, ClipboardItem, dialog, nativeImage, nativeTheme, net, powerMonitor, protocol, screen, shell, systemPreferences, webContents } from 'electron';
import { DateDisplayPreferences } from './appearance/dateDisplayPreferences';
import fs from 'node:fs';
import path from 'node:path';
import { installApplicationMenu, installDockIcon } from './app/appMenu';
import { basilUrlsIn, claimSingleInstance } from './app/singleInstance';
import { ignoreBrokenStandardStreams } from './app/brokenPipeGuard';
import { AudioPipeBridge } from './nativeHelper/audioPipeBridge';
import { BackendApiClient } from './backend/backendApiClient';
import { findAvailableLoopbackPort } from './backend/availablePort';
import { planBackendLaunch } from './backend/backendLaunchPlan';
import { createNativeRestartOffer, createNativeStartFailureDialog } from './backend/backendDialogs';
import { createHealthProbe, waitUntilBackendAnswers } from './backend/backendHealthProbe';
import { BackendResponsivenessMonitor } from './backend/backendResponsivenessMonitor';
import { BackendStartFailurePresenter } from './backend/backendStartFailurePresenter';
import { assessStartupProgress, startFailureMessage } from './backend/backendStartupProgress';
import { BackendSupervisor } from './backend/backendSupervisor';
import { developmentRestartScriptPath, developmentSupervisorIsRunning, runDevelopmentRestart } from './backend/developmentBackendRestart';
import { sweepLeftoverBackends, systemProcessOps } from './backend/staleBackendSweep';
import { resolveAppSupportDir, resolveServerPortPath } from './platformPaths';
import { installBridgeRouter } from './bridge/bridgeRouterWiring';
import { openExternalUrl } from './bridge/openPolicy';
import { routeHelperNotification, type HelperNotification } from './nativeHelper/helperEventRouter';
import { HotkeyConsentNotice } from './hotkeys/hotkeyConsentNotice';
import { createElectronConsentSurface } from './hotkeys/electronConsentSurface';
import { createNativeHelperServices } from './nativeHelper/nativeHelperServices';
import { createWindowDialogs } from './windows/windowDialogs';
import { installQuitFlow } from './app/quitFlow';
import { StartupLoadingDismissal } from './app/startupLoadingDismissal';
import { backendDiagnosticEnvironment, DiagnosticLogging, operatingSystemLabel, ProblemReporter } from './app/diagnostics';
import { FilePreviewService } from './agentTaskResult/filePreviewService';
import { HostDefaults } from './hostDefaults';
import { createHostWebSocket } from './backend/hostWebSocketWiring';
import { HostSecretResponder } from './auth/hostSecrets';
import { ConnectionTokenEntryCoordinator } from './auth/connectionTokenEntry';
import { CredentialVault } from './auth/credentialVault';
import { AccountCredentialStore, AuthService } from './auth/authService';
import { handleBasilUrl } from './app/basilUrlScheme';
import { NativeHelperClient } from './nativeHelper/nativeHelperClient';
import { MicrophoneCapture, RecordingOwnerRegistry, type MicrophoneCaptureDeps, type MicrophonePermission, type MicrophoneStream } from './nativeHelper/microphoneCapture';
import { createAgentTaskCaptureBundle } from './agentTaskCapture/agentTaskCaptureAssembly';
import { writePastedImageDataUrls } from './agentTaskResult/agentTaskHost';
import { hotkeyDisplayString } from './transcription/transcriptionText';
import { ModelDownloadHost } from './models/modelDownloadHost';
import { BasilBoardHost } from './board/basilBoardHost';
import { MeetingDetectedPanelHost } from './meeting/meetingDetectedPanelHost';
import { createVoiceMode, type VoiceModeBundle } from './voiceMode/voiceModeAssembly';
import { installTranscriptionDragArea } from './transcription/transcriptionDragArea';
import { installAgentTaskHeaderPointer } from './agentTaskResult/agentTaskHeaderPointer';
import { createCaptureServices } from './windowCapture/captureWiring';
import { createAssistantSessionBundle } from './assistantSession/assistantSessionBundle';
import { AudioFileUploadHost } from './audioFileUpload/audioFileUploadHost';
import { LocalWebPreviewHost } from './localWebPreview/localWebPreviewHost';
import { onThermalStateChange, setThermalState } from './nativeHelper/systemThermalState';
import { resolveTextSizeShortcut, type TextSizeShortcut } from './appearance/textSizeShortcut';
import { installPreviewFileProtocolHandler, PreviewFolderRegistry } from './localWebPreview/localWebPreviewProtocol';
import { createTranscriptionWidgetHost } from './transcription/transcriptionWidgetAssembly';
import { TransientPopoverHost } from './windows/popoverHost';
import { installBasilAppProtocolHandler, registerBasilAppSchemePrivilege } from './app/protocolHandler';
import { RendererInitCoordinator } from './bridge/rendererInitCoordinator';
import { createSetupBundle, readLocalOnboardingCompleted, type SetupBundle } from './setup/setupBundle';
import { installNavigationGuards } from './windows/navigationGuards';
import { createTrayController } from './tray/trayAssembly';
import { TrayStateMachine } from './tray/trayManager';
import { BasilAutoUpdater } from './app/updater';
import { AgentTaskWindowPresenceReporter } from './agentTaskResult/agentTaskWindowPresence';
import { UpdateFlow } from './app/updateFlow';
import { createNativeUpdatePromptUi } from './app/updatePromptUi';
import { WindowManager } from './windows/windowManager';
import { startRendererStallWatchdog } from './windows/rendererStallWatchdogHost';
import { themeBootstrapStyle } from './appearance/themeBroadcast';
import { bootstrapRuntimeProfile } from './runtime/runtimeProfile';
import { namespacedKeychain, publishValidationProbe, validationMenu } from './runtime/validationLaunch';
import { syntheticAudioFixturePath, syntheticMicrophoneDeps } from './nativeHelper/syntheticMicrophone';

ignoreBrokenStandardStreams();
app.setName('Basil');

const runtimeBootstrap = bootstrapRuntimeProfile(process.argv);
if (!runtimeBootstrap.ok) {
  process.stderr.write(`${runtimeBootstrap.message}\n`);
  process.exit(64);
}
const runtimeProfile = runtimeBootstrap.profile;
// A validation session's folders and backend come from its manifest, before anything resolves a path from them.
Object.assign(process.env, runtimeProfile.sessionEnvironment() ?? {});

if (process.env.BASIL_APP_DATA_DIR) {
  app.setPath('userData', process.env.BASIL_APP_DATA_DIR);
}

registerBasilAppSchemePrivilege(protocol);

function resolveResourceDir(subpath: string): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, subpath);
  }
  return path.resolve(__dirname, '..', '..', 'resources', subpath);
}

function resolveNativeHelperBinary(): string {
  const binDir = resolveResourceDir('native-helper');
  if (process.platform === 'darwin') return path.join(binDir, 'BasilMacHelper');
  if (process.platform === 'win32') return path.join(binDir, 'basil-win-helper.exe');
  return path.join(binDir, 'basil-linux-helper');
}

function checkLinuxUserNamespaceSandbox(): void {
  if (process.platform !== 'linux' || !process.env.APPIMAGE) return;
  try {
    const val = fs.readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf-8').trim();
    if (val === '1') {
      // eslint-disable-next-line no-console
      console.warn(
        'Ubuntu AppArmor unprivileged userns restriction detected. The AppImage launcher installs /etc/apparmor.d/basil-appimage on first run; the Basil .deb package installs /etc/apparmor.d/basil. Do not pass --no-sandbox.',
      );
    }
  } catch {
    // Kernel does not enforce apparmor_restrict_unprivileged_userns
  }
}

checkLinuxUserNamespaceSandbox();

let quitFlow: { isQuitting: () => boolean } | null = null;
let textSizeShortcutHandler: ((shortcut: TextSizeShortcut) => void) | null = null;

/** `basil://` URLs can arrive before the app is ready (a cold launch from the browser), so they wait here until a handler exists. */
const pendingBasilUrls: string[] = process.platform === 'darwin' || runtimeProfile.isValidation ? [] : basilUrlsIn(process.argv);
let basilUrlHandler: ((url: string) => void) | null = null;
/** What a second launch asks of this running Basil on Windows and Linux; macOS reopens through `activate`. Set once the window manager exists. */
let secondLaunchHandler: (() => void) | null = null;
const claimedSingleInstance = claimSingleInstance(app, { platform: process.platform, isValidation: runtimeProfile.isValidation }, (argv) => {
  for (const url of basilUrlsIn(argv)) {
    if (basilUrlHandler) basilUrlHandler(url);
    else pendingBasilUrls.push(url);
  }
  secondLaunchHandler?.();
});
// A copy that finds Basil already running has handed its command line over and has nothing started yet to unwind.
if (!claimedSingleInstance) process.exit(0);
app.on('open-url', (event, url) => {
  event.preventDefault();
  // A validation session never takes `basil://` URLs, which belong to the owner's real Basil.
  if (runtimeProfile.isValidation) return;
  if (basilUrlHandler) basilUrlHandler(url);
  else pendingBasilUrls.push(url);
});
installNavigationGuards(app, (url) => void openExternalUrl(url));
// `TextSizeShortcutMonitor`: the text size keys work in every Basil window and are consumed there.
app.on('web-contents-created', (_event, contents) => {
  contents.on('before-input-event', (event, input) => {
    const shortcut = resolveTextSizeShortcut(input);
    if (!shortcut || !textSizeShortcutHandler) return;
    event.preventDefault();
    textSizeShortcutHandler(shortcut);
  });
});

app.whenReady().then(() => {
  const assetsRoot = resolveResourceDir('web-assets');
  installBasilAppProtocolHandler(protocol, net, assetsRoot);
  const previewFolders = new PreviewFolderRegistry();
  installPreviewFileProtocolHandler(protocol, previewFolders);

  const hostDefaults = new HostDefaults();
  // The name stays `macosVersion` because the backend's problem-report field is `macos_version`, but the value names the real platform.
  const macosVersion = operatingSystemLabel(process.platform, process.getSystemVersion());
  const diagnosticLogging = new DiagnosticLogging(hostDefaults, app.getVersion(), macosVersion);

  // Tells the person, once, that the backend did not start, why, and where the log is.
  const startFailurePresenter = new BackendStartFailurePresenter({
    dialog: createNativeStartFailureDialog(),
    existingLogPath: () => {
      const logPath = path.join(resolveAppSupportDir(), 'logs', 'backend.log');
      return fs.existsSync(logPath) ? logPath : null;
    },
    revealLog: (logPath) => shell.showItemInFolder(logPath),
    quit: () => app.quit(),
    log: (message) => console.error(`[BasilDesktop] ${message}`),
  });
  // A backend an earlier run left behind, such as one a crash orphaned, keeps the data folder open. Only a packaged copy can match its own bundle's interpreter, and a validation launch must never end anything outside its own session.
  const sweepsLeftoverBackends = app.isPackaged && process.platform !== 'win32' && !runtimeProfile.isValidation;

  const backend = new BackendSupervisor({
    // Packaged, the backend is the bundle's own `backend` folder; unpackaged, it is the checkout's, exactly as before.
    launch: async () =>
      planBackendLaunch({
        packaged: app.isPackaged,
        platform: process.platform,
        resourcesPath: process.resourcesPath,
        sourceBackendRoot: path.resolve(__dirname, '..', '..', '..', 'backend', 'src'),
        appSupportDir: resolveAppSupportDir(),
        portFile: resolveServerPortPath(),
        port: await findAvailableLoopbackPort(),
        env: backendDiagnosticEnvironment(process.env, diagnosticLogging.isEnabled),
      }),
    portFilePath: () => resolveServerPortPath(),
    logsDir: () => path.join(resolveAppSupportDir(), 'logs'),
    onProblem: (message) => console.error(`[BasilDesktop] ${message}`),
    sweepLeftovers: sweepsLeftoverBackends
      ? async (launch) => {
          const moduleIndex = launch.backendEntryArgs.indexOf('-m');
          const entryModule = moduleIndex >= 0 ? launch.backendEntryArgs[moduleIndex + 1] : undefined;
          if (!entryModule) return;
          await sweepLeftoverBackends({
            pythonExecutable: launch.pythonExecutable,
            entryModule,
            protectedPids: [process.pid, process.ppid],
            ops: systemProcessOps,
            log: (message) => console.info(`[BasilDesktop] ${message}`),
          });
        }
      : undefined,
    onStartFailure: (reason) => void startFailurePresenter.present(reason).catch((error: unknown) => console.error(`[BasilDesktop] The start-failure dialog could not be shown: ${error instanceof Error ? error.message : String(error)}`)),
  });

  // Offers a restart when the backend stops answering, and restarts it without asking after a minute. It runs when this host owns the backend. Under `./dev.sh`, which starts the backend itself, it runs only while that script is alive and restarts through the script's own `restart` command, as a full build restarts its own. Validation launches never run it.
  const hostOwnsBackend = process.env.BASIL_SKIP_BACKEND_SPAWN !== '1';
  const developmentRestartScript = hostOwnsBackend || runtimeProfile.isValidation ? null : developmentRestartScriptPath();
  const probeBackendHealth = createHealthProbe(() => backend.getPort());
  const responsivenessMonitor = new BackendResponsivenessMonitor({
    probe: probeBackendHealth,
    monotonicSeconds: () => performance.now() / 1000,
    isShuttingDown: () => backend.isStopping || (developmentRestartScript !== null && !developmentSupervisorIsRunning()),
    restartBackend: () => (developmentRestartScript ? runDevelopmentRestart(developmentRestartScript, { log: (message) => console.warn(`[BasilDesktop] ${message}`) }) : backend.restart()),
    waitForBackend: async () => {
      await waitUntilBackendAnswers(probeBackendHealth, { shouldStop: () => backend.isStopping });
    },
    offerRestart: createNativeRestartOffer(),
    log: (message) => console.warn(`[BasilDesktop] ${message}`),
  });

  const backendApi = new BackendApiClient(
    () => backend.getPort(),
    () => backend.getHostToken(),
  );

  const problemReporter = new ProblemReporter({
    api: backendApi,
    appVersion: app.getVersion(),
    macosVersion,
    showMessageBox: async (options) => (await dialog.showMessageBox({ ...options, defaultId: 0, noLink: true })).response,
    showItemInFolder: (fullPath) => shell.showItemInFolder(fullPath),
    openExternal: async (url) => {
      try {
        return await openExternalUrl(url);
      } catch {
        return false;
      }
    },
    copyText: (text) => clipboard.writeText(text),
  });
  const reportProblem = (source: string) => problemReporter.reportChoosingDestination(source, null);
  const diagnosticLoggingControl = {
    get isEnabled() {
      return diagnosticLogging.isEnabled;
    },
    enable: () => diagnosticLogging.enable(),
    disable: () => diagnosticLogging.disable(),
    revealFolder: () => diagnosticLogging.revealFolder((fullPath) => shell.showItemInFolder(fullPath)),
  };

  let backendConnected = false;
  let helperReady = false;
  let voiceMode: VoiceModeBundle | null = null;
  let rendererInit: RendererInitCoordinator | null = null;
  let setupBundle: SetupBundle | null = null;
  let localWebPreview: LocalWebPreviewHost | null = null;

  const helper = new NativeHelperClient(resolveNativeHelperBinary());
  let thermalChangeSeen = false;
  powerMonitor.on('thermal-state-change', (event) => {
    thermalChangeSeen = true;
    setThermalState(event.state);
  });
  onThermalStateChange(() => rendererInit?.meetings.thermalStateChanged());
  let helperStarted: Promise<unknown> = Promise.reject(new Error('Native helper binary is missing.'));
  helperStarted.catch(() => {});
  if (fs.existsSync(resolveNativeHelperBinary())) {
    helperStarted = helper.start();
    void helperStarted
      .then((hello) => {
        helperReady = true;
        // eslint-disable-next-line no-console
        console.info('[BasilDesktop] Native helper ready:', JSON.stringify(hello));
        if (process.platform === 'darwin') void helper.request('system.observeSessionState', {}).catch(() => {});
        if (process.platform === 'darwin') {
          void helper
            .request('system.thermalState', {})
            .then((result) => {
              if (!thermalChangeSeen) setThermalState((result as { state?: unknown } | null)?.state);
            })
            .catch(() => {});
        }
        if (backendConnected && rendererInit) {
          void rendererInit.syncHotkeysToHelper();
        }
      })
      .catch((err) => {
        // eslint-disable-next-line no-console
        console.warn('[BasilDesktop] Native helper startup warning:', err instanceof Error ? err.message : String(err));
      });
  }

  const filePreviewService = new FilePreviewService();
  const audioPipe = new AudioPipeBridge();
  const trayState = new TrayStateMachine();
  const preloadPath = path.join(__dirname, '..', 'preload', 'index.js');

  const dateDisplay = new DateDisplayPreferences({
    loadGeneralSettings: async () =>
      (await backendApi.getJson<{ settings?: Record<string, unknown> }>('/settings/general'))?.settings ?? null,
    broadcastScript: (script) => {
      for (const contents of webContents.getAllWebContents()) {
        if (contents.isDestroyed() || !contents.getURL().startsWith('basil-app://')) continue;
        void contents.executeJavaScript(script, false).catch(() => undefined);
      }
    },
  });

  const windowManager = new WindowManager({
    preloadPath,
    getWebviewToken: () => backend.getWebviewToken(),
    getBackendPort: () => backend.getPort(),
    getTextScale: () => rendererInit?.getTextScale() ?? 1.0,
    getBlueprintReveal: () => rendererInit?.getBlueprintReveal() ?? false,
    getDateDisplay: () => ({ ...dateDisplay.payload() }),
    getPageConfig: (windowKind) => setupBundle?.flow.pageConfig(windowKind) ?? null,
    getInitialRootStyle: () => (rendererInit ? themeBootstrapStyle(rendererInit.getTheme()) : null),
  });

  // When a page stops answering for three seconds, saves native samples of it, the GPU process and this one under `~/.basil/diagnostics/ui-stalls`. Validation launches use isolated roots and never run it.
  if (!runtimeProfile.isValidation) startRendererStallWatchdog(windowManager);

  const popoverHost = new TransientPopoverHost(preloadPath, (webContentsId) =>
    windowManager.registerTransientWebContents(webContentsId),
  );

  let updateFlow: UpdateFlow | null = null;
  const updater = new BasilAutoUpdater({
    onStatus: (status) => {
      windowManager.broadcastHostDispatch('onUpdaterStatus', [status]);
      updateFlow?.handleStatus(status);
    },
  });
  updateFlow = new UpdateFlow(updater, createNativeUpdatePromptUi());

  // A validation session has no updater, as Swift creates no Sparkle controller for one. Neither does a build without an update feed: build_electron_app.sh writes app-update.yml only when it was given one, and an unpackaged run has none.
  const updatesConfigured = app.isPackaged && fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'));
  const checkForUpdates = runtimeProfile.isValidation || !updatesConfigured ? null : () => void updateFlow?.check(true);
  if (checkForUpdates) {
    // Like Sparkle's automatic checks: shortly after launch, then daily. An automatic check is silent unless an update exists.
    const startupCheck = setTimeout(() => void updateFlow?.check(false), 60_000);
    const dailyCheck = setInterval(() => void updateFlow?.check(false), 24 * 60 * 60 * 1000);
    startupCheck.unref();
    dailyCheck.unref();
  }
  const trayIconsDir = resolveResourceDir('tray-icons');
  installDockIcon(trayIconsDir, path.resolve(__dirname, '..', '..', 'build', 'icon.png'));
  const validationSessionRoot = runtimeProfile.sessionRoot;
  installApplicationMenu({
    checkForUpdates,
    plainTextPasteShortcut: !runtimeProfile.suppressesAmbientBehavior,
    extraMenus: validationSessionRoot
      ? [
          validationMenu({
            sessionRoot: validationSessionRoot,
            windowManager,
            openSettings: () => windowManager.openOrFocus('settings'),
            openBoard: () => windowManager.openOrFocus('basilBoard'),
            agentTasks: () => rendererInit?.agentTasks ?? null,
            localWebPreview: () => localWebPreview,
            revealInFinder: (fullPath) => shell.showItemInFolder(fullPath),
          }),
        ]
      : [],
    openWindow: (kind) => windowManager.openOrFocus(kind),
    // The mini panels hide on Command-W, as their dismiss buttons do, so their rows survive until they are shown again.
    closeWindow: (window) => {
      const windowId = windowManager.listOpenWindowIds().find((id) => windowManager.browserWindowFor(id) === window);
      const kind = windowId ? windowManager.getWindowKind(windowId) : undefined;
      if (windowId && (kind === 'proactiveSuggestions' || kind === 'scheduledRuns')) windowManager.applyVerb(windowId, 'hide');
      else window.close();
    },
  });

  const trayController = createTrayController({
    trayState,
    trayIconsDir,
    windowManager,
    rendererInit: () => rendererInit,
    transcription: () => transcription,
    // `StatusBarMenuBuilder` has no update item; on macOS it is in the app menu.
    checkForUpdates: process.platform === 'darwin' ? null : checkForUpdates,
    reportProblem: () => void reportProblem('menu_bar'),
  });
  trayController.init();

  app.on('activate', () => {
    windowManager.openOrFocus('basilBoard');
  });
  // Launching Basil again on Windows or Linux brings up Home in the copy that is running, as clicking the Dock icon does on macOS.
  secondLaunchHandler = () => {
    windowManager.openOrFocus('basilBoard');
  };

  const helperServices = createNativeHelperServices(helper, () => helperStarted);
  const windowDialogs = createWindowDialogs(windowManager);

  const credentialVault = new CredentialVault(namespacedKeychain(helperServices.loginKeychain, runtimeProfile));
  const authService = new AuthService(backendApi, new AccountCredentialStore(credentialVault, credentialVault.keychainAccess));
  void authService.ensurePreferenceLoaded();
  const hostSecrets = new HostSecretResponder(credentialVault);

  rendererInit = new RendererInitCoordinator({
    api: backendApi,
    dateDisplayChanged: (settings) => dateDisplay.applySettings(settings),
    auth: authService,
    connectionSecrets: {
      store: (account, value) => hostSecrets.storeConnectionToken(account, value, null),
      delete: (account) => hostSecrets.deleteConnectionToken(account),
      has: (account) => hostSecrets.hasConnectionToken(account),
    },
    windowManager,
    getHostToken: () => backend.getHostToken(),
    defaults: hostDefaults,
    diagnosticLogging: diagnosticLoggingControl,
    reportProblem,
    meetingNative: {
      microphoneStream: helperServices.audioStream,
      systemAudio: helperServices.systemAudio,
      microphoneAccessStatus: () =>
        process.platform === 'darwin' || process.platform === 'win32' ? systemPreferences.getMediaAccessStatus('microphone') : 'granted',
      requestMicrophoneAccess: () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : Promise.resolve(true)),
    },
    writeClipboard: (content) => {
      clipboard.clear();
      void clipboard.write([new ClipboardItem(content.rtf ? { 'text/plain': content.text, 'text/rtf': content.rtf } : { 'text/plain': content.text })]);
    },
    pickPaths: windowDialogs.pickPaths,
    pickSavePath: windowDialogs.pickSavePath,
    writeTextFile: (filePath, text) => fs.promises.writeFile(filePath, text, 'utf-8'),
    trayController,
    trayState,
    getBackendPort: () => backend.getPort(),
    readStartupProgress: () => backend.readStartupProgress(),
    forwardToNativeHelper: (method, params) => helper.request(method, params),
    openExternalUrl: async (url) => {
      await openExternalUrl(url);
    },
    readStatusIconDataUrl: (filename) => {
      const iconPath = path.join(trayIconsDir, path.basename(filename));
      try {
        return `data:image/png;base64,${fs.readFileSync(iconPath).toString('base64')}`;
      } catch {
        return null;
      }
    },
    suppressesAmbientBehavior: runtimeProfile.suppressesAmbientBehavior,
    validationSessionRoot: () => validationSessionRoot,
  });
  const textSizeController = rendererInit.textSize;
  if (!runtimeProfile.suppressesAmbientBehavior) textSizeShortcutHandler = (shortcut) => textSizeController.handle(shortcut);

  setupBundle = createSetupBundle({
    windowManager,
    api: backendApi,
    auth: authService,
    forward: (method, params) => helperServices.request(method, params),
    rendererInit,
    trayController,
    getBackendPort: () => backend.getPort(),
    openExternal: async (url) => {
      await openExternalUrl(url);
    },
    reportProblem: (source, detail, openReport) => problemReporter.report(source, detail, openReport),
    assistantSessions: () => rendererInit?.assistantSessions?.setupLauncher ?? null,
    skipsFirstRunPermissionGate: runtimeProfile.skipsFirstRunPermissionGate,
    suppressesResumeToast: runtimeProfile.suppressesAmbientBehavior,
  });
  rendererInit.setSetupBundle(setupBundle);

  let startupDismissed = false;
  const startupDismissal = new StartupLoadingDismissal(() => windowManager.applyVerb('startupLoading', 'close'));
  let modelDownloads: ModelDownloadHost | null = null;

  const { captureEligibility, answerCaptureRequest, activityCaptureServices, captureRegion } = createCaptureServices({ backendApi, helper, helperStarted: () => helperStarted });
  rendererInit.setActivityCaptureServices(activityCaptureServices);

  const hotkeyConsent = new HotkeyConsentNotice(createElectronConsentSurface(), (message) => console.warn(`[BasilDesktop] ${message}`));
  helper.on('event', (notification: HelperNotification) =>
    routeHelperNotification(notification, { windowManager, transcription, captureEligibility, rendererInit: () => rendererInit, voiceMode: () => voiceMode, hotkeyConsent }),
  );

  const connectionTokens = new ConnectionTokenEntryCoordinator(backendApi, hostSecrets);
  rendererInit.agentTasks.setConnectionTokens(connectionTokens);

  basilUrlHandler = (url) => {
    void handleBasilUrl(url, {
      completeOAuth: (tokens) => authService.completeOAuthWithTokens(tokens),
      completeSlackOAuth: (state, code) => backendApi.postJson('/settings/connections/slack/complete_oauth', { state, code }),
      connectionCompleted: (info) => rendererInit?.settingsHandlers.handleConnectionCompleted(info),
      // eslint-disable-next-line no-console
      log: (message) => console.warn('[BasilDesktop]', message),
    });
  };
  for (const url of pendingBasilUrls.splice(0)) basilUrlHandler(url);

  const hostWs = createHostWebSocket({
    backend,
    api: backendApi,
    secrets: hostSecrets,
    connectionTokens,
    windowManager,
    helperRequest: (method, params) => helperServices.request(method, params),
    handleCaptureRequest: answerCaptureRequest,
    captureEligibility,
    rendererInit: () => rendererInit,
    modelDownloads: () => modelDownloads,
    transcription: () => transcription,
    onConnected: () => {
      backendConnected = true;
      backend.noteReady();
      // eslint-disable-next-line no-console
      console.info(`[BasilDesktop] Host WebSocket connected to 127.0.0.1:${backend.getPort()}`);
      trayController.updateFlags({ backendStarting: false });
      void Promise.all([rendererInit?.hydrateAllFromBackend(), dateDisplay.refresh()]).then(() => {
        if (helperReady) {
          // Ensure hotkeys are configured even if helper completed right around connect.
          void rendererInit?.syncHotkeysToHelper();
        }
        if (!startupDismissed) {
          startupDismissed = true;
          startupDismissal.complete();
          if (!runtimeProfile.suppressesAmbientBehavior) {
            void voiceMode?.coordinator.resumeIfEnabledAtLaunch();
            void rendererInit?.trayFeatures.autostartAtLaunch();
          }
        }
        const openWindowKind = process.env.BASIL_OPEN_WINDOW?.trim();
        if (openWindowKind) {
          for (const kind of openWindowKind.split(',').map((k) => k.trim()).filter(Boolean)) {
            if (kind === 'transcriptionWidget') void transcription.show(false);
            else windowManager.openOrFocus(kind);
          }
        }
      });
    },
  });
  // `AgentTaskWindowPresenceReporter`: while an agent-task window is open the backend keeps its local model loaded, and it forgets the report when the socket drops, so every open window is announced again on connect.
  const windowPresence = new AgentTaskWindowPresenceReporter(
    {
      listWindowIds: () => [...windowManager.listOpenWindowIds(), ...windowManager.listEmbeddedViewIds()],
      kindOf: (windowId) => windowManager.getWindowKind(windowId),
      agentTaskIdOf: (windowId) => rendererInit?.agentTasks.detachedRootTaskIdFor(windowId) ?? '',
    },
    hostWs,
  );
  const reconcileWindowPresence = () => windowPresence.reconcile();
  windowManager.onWindowsChanged(reconcileWindowPresence);
  windowManager.onPresentationClosed(reconcileWindowPresence);
  windowManager.onPageLoaded(reconcileWindowPresence);
  hostWs.onConnectionChange((connected) => windowPresence.onConnectionChange(connected));
  hostWs.start();
  const validationManifest = runtimeProfile.manifest;
  if (validationManifest) {
    void backendApi.getJson('/health', 5_000).then(() => true, () => false).then((available) => publishValidationProbe(validationManifest, available));
  }

  void setupBundle.evaluateOnboarding(readLocalOnboardingCompleted(process.env.HOME || app.getPath('home')), async () => {
    for (let waited = 0; waited < 10 && !backendConnected; waited += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    return backendConnected;
  });
  setTimeout(() => void setupBundle?.presentResumeToastIfPending(), 3_500);

  const recordingOwners = new RecordingOwnerRegistry();
  const syntheticAudioFixture = syntheticAudioFixturePath(validationSessionRoot);
  const microphoneDeps: MicrophoneCaptureDeps = syntheticAudioFixture ? syntheticMicrophoneDeps(syntheticAudioFixture) : {
    permissionStatus: () =>
      process.platform === 'darwin' || process.platform === 'win32'
        ? (systemPreferences.getMediaAccessStatus('microphone') as MicrophonePermission)
        : 'granted',
    requestPermission: () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : Promise.resolve(true)),
    startStream: async (sampleRateHz) => {
      await helperStarted;
      return (await helper.request('audio.startStream', { sampleRateHz, captureMicrophone: true })) as MicrophoneStream;
    },
    stopStream: async (streamId) => {
      await helper.request('audio.stopStream', { streamId });
    },
    connectPipe: (socketPath, onSamples, onError) => {
      const pipe = new AudioPipeBridge();
      pipe.connect(socketPath, (frame) => {
        if (frame.track === 0) onSamples(frame.samples);
      }, onError);
      return pipe;
    },
  };
  const microphone = new MicrophoneCapture(microphoneDeps, recordingOwners);
  rendererInit.setAudioFileUpload(
    new AudioFileUploadHost({
      windowManager,
      api: backendApi,
      getTheme: () => rendererInit!.getTheme() as unknown as Record<string, unknown>,
      getFonts: () => rendererInit!.getFonts(),
      showOpenDialog: (parent, options) => dialog.showOpenDialog(parent, options),
      writeClipboard: (text) => clipboard.writeText(text),
    }),
  );
  localWebPreview = new LocalWebPreviewHost({
    windowManager,
    api: backendApi,
    folders: previewFolders,
    getPort: () => Number(backend.getPort()) || 0,
    getTheme: () => rendererInit!.getTheme(),
    getFonts: () => rendererInit!.getFonts(),
    openExternal: (url) => void openExternalUrl(url),
    validationSessionRoot: () => validationSessionRoot,
    presentValidationAlert: (message) => void dialog.showMessageBox({ type: 'warning', message: 'Validation fixture unavailable', detail: message, buttons: ['OK'] }),
  });
  rendererInit.setLocalWebPreview(localWebPreview);
  rendererInit.setAssistantSessions(
    createAssistantSessionBundle({
      windowManager,
      api: backendApi,
      microphone: new MicrophoneCapture(microphoneDeps, recordingOwners),
      helperRequest: (method, params) => helperServices.request(method, params),
      getTheme: () => rendererInit!.getTheme(),
      hotkeyDisplay: () => hotkeyDisplayString(rendererInit?.hotkeyBinding('assistant_session')),
      blueprintReveal: () => rendererInit?.getBlueprintReveal() ?? false,
      writeClipboard: (text) => clipboard.writeText(text),
      openExternal: (url) => void openExternalUrl(url),
      recordingChanged: (isRecording) => {
        rendererInit?.setRecordingOwner('assistantSession', isRecording);
        rendererInit?.setCancelRecordingSourceActive('assistantSession', isRecording);
      },
      captureActiveWindow: activityCaptureServices.captureActiveWindow,
      captureRegion,
    }),
  );
  const transcription = createTranscriptionWidgetHost({
    api: backendApi,
    windowManager,
    socket: hostWs,
    microphone,
    helper,
    popoverHost,
    rendererInit: () => rendererInit,
    onRecordingChanged: (isRecording) => trayState.update({ top: isRecording ? 'R' : trayController.getFlags().hotkeysEnabled ? 'G' : 'N' }),
  });
  rendererInit.attachTranscriptionHost(transcription);
  installTranscriptionDragArea(windowManager);
  installAgentTaskHeaderPointer(windowManager);

  rendererInit.setAgentTaskCapture(
    createAgentTaskCaptureBundle({
      windowManager,
      api: backendApi,
      recordingOwners,
      newMicrophone: () => new MicrophoneCapture(microphoneDeps, recordingOwners),
      rendererInit: () => rendererInit,
      sendSocketMessage: (message) => hostWs.send(message),
      getPort: () => Number(backend.getPort()) || 8000,
      beep: () => shell.beep(),
    }),
  );

  modelDownloads = new ModelDownloadHost({
    windowManager,
    getJson: (routePath) => backendApi.getJson(routePath),
    postJson: (routePath, body) => backendApi.postJson(routePath, body),
    getTheme: () => rendererInit!.getTheme(),
    getFonts: () => rendererInit!.getFonts(),
    appIconDataUrl: () => {
      for (const candidate of [path.join(trayIconsDir, 'DockIcon.png'), path.resolve(__dirname, '..', '..', 'build', 'icon.png')]) {
        const image = fs.existsSync(candidate) ? nativeImage.createFromPath(candidate) : null;
        if (image && !image.isEmpty()) return image.resize({ width: 128, height: 128, quality: 'best' }).toDataURL();
      }
      return null;
    },
  });
  rendererInit.setModelDownloads(modelDownloads);
  modelDownloads.start();
  // Without its host, detected meetings and recording starts reach no mini panel, as Swift registers neither observer.
  if (!runtimeProfile.suppressesAmbientBehavior) rendererInit.setMeetingDetection(
    new MeetingDetectedPanelHost({
      windowManager,
      meetings: rendererInit.meetings,
      postJson: (routePath, body) => backendApi.postJson(routePath, body),
      openExternalUrl: (url) => void openExternalUrl(url),
      activateApp: () => app.focus({ steal: true }),
      getTheme: () => rendererInit!.getPanelTheme(),
      getFonts: () => rendererInit!.getFonts(),
      cursorWorkArea: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
    }),
  );
  rendererInit.setBasilBoardHost(
    new BasilBoardHost({
      windowManager,
      voice: {
        microphone: new MicrophoneCapture(microphoneDeps, recordingOwners),
        postMultipart: (routePath, form, timeoutMs) => backendApi.postMultipart(routePath, form, timeoutMs),
      },
      showOpenDialog: windowDialogs.showBoardOpenDialog,
      writePastedImages: (dataUrls, prefix) => writePastedImageDataUrls(dataUrls, prefix),
      openConversationWindow: () => windowManager.openOrFocus('conversation'),
      showStandaloneAgentHistory: (anchorFrame) => rendererInit?.agentTasks.showStandaloneHistory(anchorFrame ? { anchorFrame } : {}),
      showStandaloneMeeting: () => rendererInit?.meetings.showStandaloneWebMeeting(),
      openMeetingWorkspace: (meetingId) => void rendererInit?.meetings.selectMeeting(meetingId),
      cursorWorkArea: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
    }),
  );

  const microphoneStatus = (): string => (process.platform === 'darwin' || process.platform === 'win32' ? systemPreferences.getMediaAccessStatus('microphone') : 'granted');
  voiceMode = createVoiceMode({
    windowManager,
    helperRequest: (method, params) => helperServices.request(method, params),
    getJson: (routePath) => backendApi.getJson(routePath),
    putJson: (routePath, body) => backendApi.putJson(routePath, body),
    getPort: () => Number(backend.getPort()) || 8000,
    getHostToken: () => backend.getHostToken(),
    defaults: hostDefaults,
    isMeetingRecording: () => rendererInit?.meetings.isRecording === true,
    isBackendConnected: () => backendConnected,
    isQuitting: () => quitFlow?.isQuitting() === true,
    microphonePermission: microphoneStatus,
    requestMicrophoneAccess: () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : Promise.resolve(true)),
    getTheme: () => rendererInit!.getTheme(),
    getFonts: () => rendererInit!.getFonts(),
    // eslint-disable-next-line no-console
    log: (message) => console.warn(`[BasilDesktop] ${message}`),
  });
  rendererInit.setVoiceMode(voiceMode.window, voiceMode.coordinator);
  voiceMode.coordinator.onChange(() => {
    const running = voiceMode?.coordinator.isRunning === true;
    if (trayController.getFlags().voiceModeRunning !== running) trayController.updateFlags({ voiceModeRunning: running });
  });

  installBridgeRouter({
    windowManager,
    popoverHost,
    filePreviewService,
    helper,
    transcription,
    checkForUpdates: () => checkForUpdates?.(),
    rendererInit: () => rendererInit,
    setupBundle: () => setupBundle,
    backendCredentials: () => ({ token: backend.getWebviewToken(), port: backend.getPort() }),
    onStartupDrawnIn: () => startupDismissal.markDrawnIn(),
  });

  nativeTheme.on('updated', () => {
    void rendererInit?.hydrateAppearanceFromBackend();
  });

  quitFlow = installQuitFlow({
    quitGate: () => rendererInit?.quitGate ?? null,
    stopVoiceMode: () => void voiceMode?.coordinator.stopForTermination(),
    expectBackendExit: () => backend.expectExit(),
    requestBackendShutdown: async () => {
      await backendApi.getJson('/health', 2000);
      await backendApi.postJson('/shutdown', undefined, 2000);
    },
    teardown: () => {
      responsivenessMonitor.stop();
      filePreviewService.dispose();
      audioPipe.disconnect();
      hostWs.stop();
      trayController.destroy();
      void helper.stop();
      backend.stop();
    },
  });


  // The backend's startup record counts as this launch's when it began after this moment, which keeps a record an earlier run left behind from being read as a failure.
  const startupLaunchSeconds = Date.now() / 1000;
  if (hostOwnsBackend) {
    backend.start();
    if (!runtimeProfile.isValidation) responsivenessMonitor.start();
  } else if (developmentRestartScript) {
    responsivenessMonitor.start();
  }

  // Open startupLoading immediately; in validation mode also open basilBoard if requested
  const startupWin = windowManager.openOrFocus('startupLoading');
  const progressPoll = setInterval(() => {
    if (startupDismissal.isDone || startupWin.browserWindow.isDestroyed()) {
      clearInterval(progressPoll);
      return;
    }
    // The backend cannot answer a request until startup finishes, so its own record is the only way to show the step, and to tell a hung backend from a busy one.
    const assessment = assessStartupProgress(backend.readStartupProgressRecord(), startupLaunchSeconds, Date.now() / 1000);
    if (assessment.kind === 'none') return;
    const message = assessment.kind === 'starting' ? assessment.message : startFailureMessage(assessment.reason);
    windowManager.callWindowGlobal(startupWin.windowId, 'window.basilStartupLoadingWindow.onStatus', [{ message }]);
    if (assessment.kind === 'failed') {
      void startFailurePresenter.present(assessment.reason).catch((error: unknown) => console.error(`[BasilDesktop] The start-failure dialog could not be shown: ${error instanceof Error ? error.message : String(error)}`));
    }
  }, 500);
});

app.on('window-all-closed', () => {
  // Basil stays resident in the menu bar / system tray across all desktop OSes.
});
