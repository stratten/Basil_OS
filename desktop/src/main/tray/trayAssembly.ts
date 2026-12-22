import { app } from 'electron';
import type { RendererInitCoordinator } from '../bridge/rendererInitCoordinator';
import { BasilTrayController } from './trayController';
import type { TrayStateMachine } from './trayManager';
import type { TranscriptionWidgetHost } from '../transcription/transcriptionWidgetHost';
import type { WindowManager } from '../windows/windowManager';

export interface TrayAssemblyDeps {
  trayState: TrayStateMachine;
  trayIconsDir: string;
  windowManager: WindowManager;
  rendererInit: () => RendererInitCoordinator | null;
  transcription: () => TranscriptionWidgetHost;
  checkForUpdates: (() => void) | null;
  reportProblem: () => void;
}

/** Builds the menu bar item with the actions of `StatusBarMenuBuilder`. */
export function createTrayController(deps: TrayAssemblyDeps): BasilTrayController {
  const { windowManager } = deps;
  const rendererInit = deps.rendererInit;
  const trayController: BasilTrayController = new BasilTrayController(deps.trayState, deps.trayIconsDir, {
    openSettings: () => windowManager.openOrFocus('settings'),
    openBasilBoard: () => windowManager.openOrFocus('basilBoard'),
    toggleHotkeys: () => {
      void rendererInit()?.setHotkeysEnabled(!trayController.getFlags().hotkeysEnabled);
    },
    toggleVoiceListener: () => {
      void rendererInit()?.trayFeatures.toggleVoiceListener();
    },
    toggleActivityCapture: () => {
      void rendererInit()?.trayFeatures.toggleActivityCapture();
    },
    toggleMeetingDetection: () => {
      void rendererInit()?.trayFeatures.toggleMeetingDetection(trayController.getFlags().meetingDetectionActive);
    },
    openConversation: () => windowManager.openOrFocus('conversation'),
    openTranscription: () => deps.transcription().toggle(),
    openTranscriptionHistory: () => windowManager.openOrFocus('settings', { tab: 'transcription', subTab: 'history' }),
    openAudioFileUpload: () => rendererInit()?.openOwnedWindow('audioFileUpload'),
    openAssistantSession: () => void rendererInit()?.assistantSessions?.hotkeys.handlePress(),
    openAgentTask: () => void rendererInit()?.agentTaskCaptureBundle?.window.show(),
    openAmbientSuggestions: () => windowManager.openOrFocus('proactiveSuggestions'),
    openNotetaker: () => rendererInit()?.meetings.showWebMeeting(),
    openVoiceMode: () => windowManager.openOrFocus('voiceMode'),
    checkForUpdates: deps.checkForUpdates,
    reportProblem: () => deps.reportProblem(),
    quitApp: () => app.quit(),
  });
  return trayController;
}
