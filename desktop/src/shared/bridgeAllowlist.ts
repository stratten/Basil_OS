/**
 * Exhaustive allowlist of page-to-host WebKit/Electron bridge handlers (31 Settings + 22 Window/Panel + jsLog).
 * Any bridge message targeting a handler outside this frozen set is rejected by preload and main.
 */

export const SETTINGS_BRIDGE_HANDLERS = [
  'basilAccountSettingsBridge',
  'basilActivityCaptureSettingsBridge',
  'basilAppearanceSettingsBridge',
  'basilAppearanceThemesBridge',
  'basilBrowserAutomationSettingsBridge',
  'basilCloudTranscriptionBridge',
  'basilConnectionsSettingsBridge',
  'basilCustomModelsBridge',
  'basilDateTimeSettingsBridge',
  'basilHomeSettingsBridge',
  'basilHotkeySettingsBridge',
  'basilMacContactsSettingsBridge',
  'basilMeetingAutomationSettingsBridge',
  'basilMeetingDetectionSettingsBridge',
  'basilMemoriesSettingsBridge',
  'basilMemoryIntelligenceSettingsBridge',
  'basilModelsSettingsBridge',
  'basilPermissionsApplicationBridge',
  'basilPermissionsCommandSecurityBridge',
  'basilPhoneControlSettingsBridge',
  'basilProactiveSuggestionsSettingsBridge',
  'basilProfileSettingsBridge',
  'basilReasoningApiModelsBridge',
  'basilReasoningDefaultsSettingsBridge',
  'basilSettingsShellBridge',
  'basilSkillsSettingsBridge',
  'basilTokenConnectBridge',
  'basilTranscriptionApiModelsBridge',
  'basilTranscriptionHistoryBridge',
  'basilTranscriptionSettingsBridge',
  'basilWritingExamplesSettingsBridge',
] as const;

export const WINDOW_PANEL_BRIDGE_HANDLERS = [
  'agentTaskBridge',
  'agentTaskCaptureBridge',
  'ambientSuggestionsBridge',
  'ambientSuggestionsLog',
  'assistantOutputHistoryBridge',
  'assistantSessionBridge',
  'audioFileUploadBridge',
  'basilBoardBridge',
  'basilProfileEditor',
  'basilReconciliation',
  'localWebPreviewBridge',
  'meetingBridge',
  'meetingDetectedPanelBridge',
  'meetingDetectedPanelLog',
  'miniPanelBridge',
  'miniPanelLog',
  'modelDownloadPanelBridge',
  'powerUserGuidePanelBridge',
  'setupAssistant',
  'setupAssistantResumeToastBridge',
  'startupLoadingWindowBridge',
  'transcriptionWidgetBridge',
  'transientPopoverBridge',
  'voiceModePanelBridge',
  'jsLog',
] as const;

export type SettingsBridgeHandler = (typeof SETTINGS_BRIDGE_HANDLERS)[number];
export type WindowPanelBridgeHandler = (typeof WINDOW_PANEL_BRIDGE_HANDLERS)[number];
export type AllowedBridgeHandler = SettingsBridgeHandler | WindowPanelBridgeHandler;

export const ALLOWED_BRIDGE_HANDLERS: ReadonlySet<string> = new Set<string>([
  ...SETTINGS_BRIDGE_HANDLERS,
  ...WINDOW_PANEL_BRIDGE_HANDLERS,
]);
