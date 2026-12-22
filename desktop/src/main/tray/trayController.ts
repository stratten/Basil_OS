import { Menu, MenuItemConstructorOptions, nativeImage, Tray } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { trayIconFilename, TrayState, TrayStateMachine } from './trayManager';

export interface TrayMenuFlags {
  backendStarting: boolean;
  hotkeysEnabled: boolean;
  voiceListenerEnabled: boolean;
  activityCaptureVisible: boolean;
  activityCaptureActive: boolean;
  meetingDetectionVisible: boolean;
  meetingDetectionActive: boolean;
  ambientSuggestionsVisible: boolean;
  /** Checks the Voice Mode item while a session or voiceprint setup runs, like `updateVoiceModeMenuState`. */
  voiceModeRunning: boolean;
}

export interface TrayControllerActions {
  openSettings: () => void;
  openBasilBoard: () => void;
  toggleHotkeys: () => void;
  toggleVoiceListener: () => void;
  toggleActivityCapture: () => void;
  toggleMeetingDetection: () => void;
  openConversation: () => void;
  openTranscription: () => void;
  openTranscriptionHistory: () => void;
  openAudioFileUpload: () => void;
  openAssistantSession: () => void;
  openAgentTask: () => void;
  openAmbientSuggestions: () => void;
  openNotetaker: () => void;
  openVoiceMode: () => void;
  /** Null where the app menu carries the item instead (macOS, as `StatusBarMenuBuilder` has none) or there is no updater (a validation session). */
  checkForUpdates: (() => void) | null;
  reportProblem: () => void;
  quitApp: () => void;
}

/**
 * Live Electron Tray + full menu-bar parity with StatusBarMenuBuilder.swift and StatusBarItem.swift.
 * Renders Basil's full-color 22x22 27-state StatusBarIcon_T*_M*_B*.png (isTemplate = false)
 * so the colored Red/Green/Yellow status dots remain visible on macOS, Windows, and Linux.
 */
export class BasilTrayController {
  private tray: Tray | null = null;
  private unsubscribe: (() => void) | null = null;
  private flags: TrayMenuFlags = {
    backendStarting: true,
    hotkeysEnabled: true,
    voiceListenerEnabled: false,
    activityCaptureVisible: false,
    activityCaptureActive: false,
    meetingDetectionVisible: false,
    meetingDetectionActive: false,
    ambientSuggestionsVisible: false,
    voiceModeRunning: false,
  };

  constructor(
    private readonly stateMachine: TrayStateMachine,
    private readonly trayIconsDir: string,
    private readonly actions: TrayControllerActions,
  ) {}

  init(): void {
    if (this.tray) return;
    const initialIcon = this.loadIconForState(this.stateMachine.getState());
    this.tray = new Tray(initialIcon);
    this.tray.setToolTip('Basil');
    this.rebuildMenu();

    this.unsubscribe = this.stateMachine.onChange((state) => {
      if (!this.tray) return;
      this.tray.setImage(this.loadIconForState(state));
      this.rebuildMenu();
    });
  }

  updateFlags(patch: Partial<TrayMenuFlags>): void {
    this.flags = { ...this.flags, ...patch };
    this.rebuildMenu();
  }

  getFlags(): TrayMenuFlags {
    return { ...this.flags };
  }

  /** The menu bar icon's screen frame, which surfaces like the setup resume toast anchor below. */
  getBounds(): Electron.Rectangle | null {
    return this.tray && !this.tray.isDestroyed() ? this.tray.getBounds() : null;
  }

  destroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.tray?.destroy();
    this.tray = null;
  }

  private loadIconForState(state: TrayState): Electron.NativeImage {
    const filename = trayIconFilename(state);
    const fullPath = path.join(this.trayIconsDir, filename);
    const fallbackPath = path.join(this.trayIconsDir, 'StatusBarIcon.png');
    const chosen = fs.existsSync(fullPath) ? fullPath : fallbackPath;
    let img = nativeImage.createFromPath(chosen);
    if (!img.isEmpty()) {
      // Match StatusBarItem.swift: 22x22 full-color icon (never template/monochrome, which strips the status dots).
      img = img.resize({ width: 22, height: 22, quality: 'best' });
      img.setTemplateImage(false);
    }
    return img;
  }

  private rebuildMenu(): void {
    if (!this.tray) return;
    const f = this.flags;
    const ready = !f.backendStarting;

    const template: MenuItemConstructorOptions[] = [];

    if (f.backendStarting) {
      template.push({
        label: 'Basil is still starting up. Hotkeys and voice turn on when it is ready.',
        enabled: false,
      });
    }

    template.push(
      { label: 'Settings', click: () => this.actions.openSettings() },
      { label: 'Basil Home', click: () => this.actions.openBasilBoard() },
      { type: 'separator' },
      {
        label: 'Hotkeys',
        type: 'checkbox',
        checked: f.hotkeysEnabled,
        enabled: ready,
        click: () => this.actions.toggleHotkeys(),
      },
      {
        label: 'Voice Activation ("Hey Basil")',
        type: 'checkbox',
        checked: f.voiceListenerEnabled,
        enabled: ready,
        click: () => this.actions.toggleVoiceListener(),
      },
    );

    if (f.activityCaptureVisible) {
      template.push({
        label: 'Activity Capture',
        type: 'checkbox',
        checked: f.activityCaptureActive,
        enabled: ready,
        click: () => this.actions.toggleActivityCapture(),
      });
    }

    if (f.meetingDetectionVisible) {
      template.push({
        label: 'Meeting/Call Detection',
        type: 'checkbox',
        checked: f.meetingDetectionActive,
        enabled: ready,
        click: () => this.actions.toggleMeetingDetection(),
      });
    }

    template.push(
      { type: 'separator' },
      { label: 'Conversation', enabled: ready, click: () => this.actions.openConversation() },
      { label: 'Transcription', enabled: ready, click: () => this.actions.openTranscription() },
      {
        label: '   Transcription History',
        enabled: ready,
        click: () => this.actions.openTranscriptionHistory(),
      },
      {
        label: '   Transcribe Audio File',
        enabled: ready,
        click: () => this.actions.openAudioFileUpload(),
      },
      {
        label: 'Open Dill (Quick Assist)',
        enabled: ready,
        click: () => this.actions.openAssistantSession(),
      },
      {
        label: 'Open Paprika (Agent)',
        enabled: ready,
        click: () => this.actions.openAgentTask(),
      },
      { type: 'separator' },
    );

    if (f.ambientSuggestionsVisible) {
      template.push({
        label: 'Proactive Suggestions',
        enabled: ready,
        click: () => this.actions.openAmbientSuggestions(),
      });
    }

    template.push(
      {
        label: 'Notetaker (Meeting / Call Assistant)',
        enabled: ready,
        click: () => this.actions.openNotetaker(),
      },
      {
        label: 'Voice Mode…',
        type: 'checkbox',
        checked: f.voiceModeRunning,
        enabled: ready,
        click: () => this.actions.openVoiceMode(),
      },
      { type: 'separator' },
      ...(this.actions.checkForUpdates ? [{ label: 'Check for Updates…', click: () => this.actions.checkForUpdates?.() }] : []),
      { label: 'Report a Problem…', click: () => this.actions.reportProblem() },
      { label: 'Quit', click: () => this.actions.quitApp() },
    );

    this.tray.setContextMenu(Menu.buildFromTemplate(template));
  }
}
