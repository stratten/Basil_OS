import type { AuthService } from '../auth/authService';
import { buildColorPickerScript, parseColorPickerRequest } from './appearanceColorPicker';
import type { ConnectionSecretStore } from './connections/connectionsModel';
import type { BackendApiClient } from '../backend/backendApiClient';
import type { HotkeyRecorder } from '../hotkeys/hotkeyRecorder';
import type { HotkeySystemState } from '../hotkeys/hotkeyConflicts';
import { HotkeySettingsPanel } from './hotkeySettingsPanel';
import {
  AVAILABLE_APPEARANCE_FONTS,
  backendAppearanceToUiSettings,
  buildThemeFromAppearanceSettings,
  DEFAULT_UI_APPEARANCE_SETTINGS,
  uiAppearanceToBackendPayload,
  type BackendAppearanceSettings,
  type BasilFontPayload,
  type BasilThemePayload,
  type UiAppearanceSettings,
} from '../appearance/themeCoordinator';
import { ProfilePermissionsBridges } from './profileAndPermissions';
import { createSettingsPanels } from './settingsPanels';
import type { SettingsPanelModule } from './settingsPanelKit';
import type { ActivityCaptureServices } from './activityCapturePanel';
import type { DiagnosticLoggingControl } from './homeSettingsPanel';
import type { AgentTaskChainExpansion } from './reasoningDefaultsModel';
import type { ProfileEditorRequest } from '../panels/profileEditorHost';
import { snappedTextScale, textSizeTarget, type TextSizeShortcut } from '../appearance/textSizeShortcut';

export interface SettingsBridgeContext {
  api: BackendApiClient;
  callWindowGlobal: (windowId: string, globalPath: string, args: unknown[]) => void;
  runWindowScript: (windowId: string, script: string) => void;
  forwardToNativeHelper: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  openWindow: (kind: string, query?: Record<string, string>) => void;
  openExternalUrl: (url: string) => Promise<void>;
  auth: AuthService;
  /** Takes general settings just read or saved, so every open page writes dates the user's way. */
  dateDisplayChanged: (settings: Record<string, unknown>) => void;
  connectionSecrets: ConnectionSecretStore;
  getAppearanceState: () => {
    settings: UiAppearanceSettings;
    theme: BasilThemePayload;
    fonts: BasilFontPayload;
    revision: number;
  };
  applyAppearanceState: (settings: UiAppearanceSettings, persistRevision?: boolean) => void;
  syncHotkeysToHelper: () => Promise<void>;
  hotkeyRecorder: HotkeyRecorder;
  readHotkeySystemState: () => Promise<HotkeySystemState>;
  syncTrayFlagsFromBackend: () => Promise<void>;
  activityCaptureServices: () => ActivityCaptureServices | null;
  diagnosticLogging: DiagnosticLoggingControl;
  reportProblem: (source: string) => Promise<void>;
  openProfileEditor: (request: ProfileEditorRequest, onClose: (didChange: boolean) => void) => void;
  reconciliation: { open(onClose: () => void): void; focusOrReopen(): void };
}

const SETTINGS_GLOBAL_BY_BRIDGE: Readonly<Record<string, string>> = {
  basilHomeSettingsBridge: 'window.basilHomeSettings.onEvent',
  basilAppearanceSettingsBridge: 'window.basilAppearanceSettings.onEvent',
  basilAppearanceThemesBridge: 'window.basilAppearanceThemes.onEvent',
  basilHotkeySettingsBridge: 'window.basilHotkeySettings.onEvent',
  basilDateTimeSettingsBridge: 'window.basilDateTimeSettings.onEvent',
  basilProfileSettingsBridge: 'window.basilProfileSettings.onEvent',
  basilModelsSettingsBridge: 'window.basilModelsSettings.onEvent',
  basilAccountSettingsBridge: 'window.basilAccountSettings.onEvent',
  basilPermissionsApplicationBridge: 'window.basilPermissionsApplication.onEvent',
  basilPermissionsCommandSecurityBridge: 'window.basilPermissionsCommandSecurity.onEvent',
  basilPhoneControlSettingsBridge: 'window.basilPhoneControlSettings.onEvent',
  basilTranscriptionSettingsBridge: 'window.basilTranscriptionSettings.onEvent',
  basilTranscriptionHistoryBridge: 'window.basilTranscriptionHistory.onEvent',
  basilMeetingAutomationSettingsBridge: 'window.basilMeetingAutomationSettings.onEvent',
  basilMeetingDetectionSettingsBridge: 'window.basilMeetingDetectionSettings.onEvent',
  basilActivityCaptureSettingsBridge: 'window.basilActivityCaptureSettings.onEvent',
  basilProactiveSuggestionsSettingsBridge: 'window.basilProactiveSuggestionsSettings.onEvent',
  basilBrowserAutomationSettingsBridge: 'window.basilBrowserAutomationSettings.onEvent',
  basilMemoryIntelligenceSettingsBridge: 'window.basilMemoryIntelligenceSettings.onEvent',
  basilMemoriesSettingsBridge: 'window.basilMemoriesSettings.onEvent',
  basilWritingExamplesSettingsBridge: 'window.basilWritingExamplesSettings.onEvent',
  basilSkillsSettingsBridge: 'window.basilSkillsSettings.onEvent',
  basilReasoningDefaultsSettingsBridge: 'window.basilReasoningDefaultsSettings.onEvent',
  basilReasoningApiModelsBridge: 'window.basilReasoningApiModels.onEvent',
  basilTranscriptionApiModelsBridge: 'window.basilTranscriptionApiModels.onEvent',
  basilCloudTranscriptionBridge: 'window.basilCloudTranscription.onEvent',
  basilCustomModelsBridge: 'window.basilCustomModels.onEvent',
  basilMacContactsSettingsBridge: 'window.basilMacContactsSettings.onEvent',
  basilConnectionsSettingsBridge: 'window.basilConnectionsSettings.onEvent',
  basilTokenConnectBridge: 'window.basilTokenConnect.onEvent',
};

export function isSettingsBridge(handlerName: string): boolean {
  return Object.prototype.hasOwnProperty.call(SETTINGS_GLOBAL_BY_BRIDGE, handlerName);
}

/** The backend's body for saving or replacing a custom theme, from the page's camelCase theme. */
function customThemeRequestBody(t: Record<string, unknown>): Record<string, unknown> {
  return {
    name: t.name,
    background_color_red: t.backgroundColorRed,
    background_color_green: t.backgroundColorGreen,
    background_color_blue: t.backgroundColorBlue,
    primary_color_red: t.primaryColorRed,
    primary_color_green: t.primaryColorGreen,
    primary_color_blue: t.primaryColorBlue,
    secondary_color_red: t.secondaryColorRed,
    secondary_color_green: t.secondaryColorGreen,
    secondary_color_blue: t.secondaryColorBlue,
    text_color_red: t.textColorRed,
    text_color_green: t.textColorGreen,
    text_color_blue: t.textColorBlue,
    surface_finish: t.surfaceFinish ?? 'metal_backdrop',
  };
}

export class SettingsBridgeHandlers {
  private persistedAppearance: UiAppearanceSettings = { ...DEFAULT_UI_APPEARANCE_SETTINGS };
  /** Whether `persistedAppearance` holds the saved settings rather than the defaults it starts with. */
  private appearanceLoaded = false;
  /** `hasUnsavedAppearanceDraft`: the Appearance page is previewing settings that are not saved yet. */
  private hasUnsavedAppearanceDraft = false;
  private draftAppearance: UiAppearanceSettings | null = null;
  private appearanceWindowId: string | null = null;

  private readonly profilePermissions: ProfilePermissionsBridges;

  private readonly panels: SettingsPanelModule[];

  constructor(private readonly ctx: SettingsBridgeContext) {
    const emit = (windowId: string, handlerName: string, event: Record<string, unknown>) => this.emit(windowId, handlerName, event);
    this.profilePermissions = new ProfilePermissionsBridges({
      api: ctx.api,
      emit,
      forwardToNativeHelper: ctx.forwardToNativeHelper,
    });
    this.panels = createSettingsPanels({
      ...ctx,
      emit,
      appearance: {
        savedChainExpansion: () => (this.appearanceLoaded ? this.persistedAppearance.agentTaskChainExpansion : null),
        saveChainExpansion: (value) => this.saveChainExpansion(value),
      },
    });
  }

  /** Saves the turn expansion with every other saved appearance value unchanged, then applies only that value to the live appearance so an unsaved Appearance preview stays as it is. */
  private async saveChainExpansion(value: AgentTaskChainExpansion): Promise<void> {
    const next = { ...this.persistedAppearance, agentTaskChainExpansion: value };
    await this.ctx.api.putJson('/settings/appearance', uiAppearanceToBackendPayload(next));
    this.persistedAppearance = next;
    this.ctx.applyAppearanceState({ ...this.ctx.getAppearanceState().settings, agentTaskChainExpansion: value }, true);
  }

  handleBackendEvent(eventType: string, json: Record<string, unknown>): void {
    for (const panel of this.panels) panel.handleBackendEvent?.(eventType, json);
  }

  handleSettingsClosed(): void {
    // `windowWillClose`: an unsaved Appearance preview is reverted however the window closed.
    if (this.hasUnsavedAppearanceDraft) this.ctx.applyAppearanceState(this.persistedAppearance, true);
    this.hasUnsavedAppearanceDraft = false;
    this.draftAppearance = null;
    this.appearanceWindowId = null;
    for (const panel of this.panels) panel.handleSettingsClosed?.();
  }

  handleConnectionCompleted(info: Record<string, string>): void {
    for (const panel of this.panels) panel.handleConnectionCompleted?.(info);
  }

  /** Setup saves hotkeys too; an open Hotkeys tab then shows the new keys. */
  refreshHotkeySettings(): Promise<void> {
    const panel = this.panels.find((candidate): candidate is HotkeySettingsPanel => candidate instanceof HotkeySettingsPanel);
    return panel ? panel.refreshFromBackend() : Promise.resolve();
  }

  private panelFor(handlerName: string): SettingsPanelModule | undefined {
    return this.panels.find((panel) => panel.bridges.has(handlerName));
  }

  /** Helper `permissions.changed` notification. */
  onPermissionsChanged(permission: string): void {
    void this.profilePermissions.onPermissionsChanged(permission);
  }

  setPersistedAppearance(settings: UiAppearanceSettings): void {
    this.persistedAppearance = { ...settings };
    this.appearanceLoaded = true;
  }

  /** The saved appearance, the role of Swift's `cachedAppearanceSettings`, or null before it has been read. */
  savedAppearance(): UiAppearanceSettings | null {
    return this.appearanceLoaded ? { ...this.persistedAppearance } : null;
  }

  /** `applyTextSizeShortcutToDraft`: while a draft is unsaved, the shortcut moves the draft's size and the page is told, so its preview is kept. */
  applyTextSizeShortcutToDraft(shortcut: TextSizeShortcut): boolean {
    if (!this.hasUnsavedAppearanceDraft || !this.draftAppearance) return false;
    const target = textSizeTarget(shortcut, this.draftAppearance.textScale);
    if (target === snappedTextScale(this.draftAppearance.textScale)) return true;
    this.draftAppearance = { ...this.draftAppearance, textScale: target };
    this.ctx.applyAppearanceState(this.draftAppearance, false);
    if (this.appearanceWindowId) this.emit(this.appearanceWindowId, 'basilAppearanceSettingsBridge', { type: 'draftTextScale', textScale: target });
    return true;
  }

  /** `handleAppearanceSettingsCacheUpdated`: saved settings changed elsewhere; an Appearance page without a draft shows them. */
  appearanceCacheUpdated(): void {
    if (this.hasUnsavedAppearanceDraft || !this.appearanceWindowId) return;
    const state = this.ctx.getAppearanceState();
    this.emit(this.appearanceWindowId, 'basilAppearanceSettingsBridge', {
      type: 'snapshot',
      protocolVersion: 1,
      revision: state.revision,
      settings: this.persistedAppearance,
      availableFonts: [...AVAILABLE_APPEARANCE_FONTS],
    });
  }

  private emit(windowId: string, handlerName: string, event: Record<string, unknown>): void {
    const globalPath = SETTINGS_GLOBAL_BY_BRIDGE[handlerName];
    if (!globalPath) return;
    this.ctx.callWindowGlobal(windowId, globalPath, [event]);
  }

  private async safeGet<T>(routePath: string): Promise<T | null> {
    try {
      return await this.ctx.api.getJson<T>(routePath);
    } catch {
      return null;
    }
  }

  async handleReady(windowId: string, handlerName: string): Promise<void> {
    if (this.profilePermissions.handles(handlerName)) {
      await this.profilePermissions.handleReady(windowId, handlerName);
      return;
    }
    const panel = this.panelFor(handlerName);
    if (panel) {
      await panel.handleReady(windowId, handlerName);
      return;
    }
    switch (handlerName) {
      case 'basilAppearanceSettingsBridge':
        await this.sendAppearanceInit(windowId);
        return;
      case 'basilAppearanceThemesBridge':
        await this.sendAppearanceThemesInit(windowId);
        return;
      case 'basilDateTimeSettingsBridge':
        await this.sendDateTimeInit(windowId);
        return;
      default:
        // eslint-disable-next-line no-console
        console.warn(`[BasilDesktop] No Settings panel handles ${handlerName}.`);
    }
  }

  /** A failed intent still answers its request, so the page never waits on "Saving..." for a result that will not come. */
  async handleIntent(windowId: string, handlerName: string, body: Record<string, unknown>): Promise<void> {
    try {
      await this.dispatchIntent(windowId, handlerName, body);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // eslint-disable-next-line no-console
      console.error(`[BasilDesktop] Settings intent ${String(body.type)} on ${handlerName} failed: ${message}`);
      if (typeof body.requestId === 'string') this.emit(windowId, handlerName, { type: 'intentResult', requestId: body.requestId, status: 'error', message });
    }
  }

  private async dispatchIntent(windowId: string, handlerName: string, body: Record<string, unknown>): Promise<void> {
    const type = typeof body.type === 'string' ? body.type : '';
    const requestId = typeof body.requestId === 'string' ? body.requestId : undefined;

    if (this.profilePermissions.handles(handlerName)) {
      await this.profilePermissions.handleIntent(windowId, handlerName, body);
      return;
    }
    const panel = this.panelFor(handlerName);
    if (panel) {
      await panel.handleIntent(windowId, handlerName, body);
      return;
    }
    if (handlerName === 'basilAppearanceSettingsBridge') {
      await this.handleAppearanceIntent(windowId, type, body, requestId);
      return;
    }
    if (handlerName === 'basilAppearanceThemesBridge') {
      await this.handleAppearanceThemesIntent(windowId, type, body, requestId);
      return;
    }
    if (handlerName === 'basilDateTimeSettingsBridge' && type === 'updateDateDisplaySettings') {
      try {
        await this.ctx.api.putJson('/settings/general', {
          ...(body.dateDisplayStyle ? { date_display_style: body.dateDisplayStyle } : {}),
          ...(body.dateFormat ? { date_format: body.dateFormat } : {}),
          ...(body.timeFormat ? { time_format: body.timeFormat } : {}),
        });
        await this.sendDateTimeInit(windowId, 'snapshot');
        if (requestId) this.emit(windowId, handlerName, { type: 'intentResult', requestId, status: 'success' });
      } catch (err) {
        if (requestId) {
          this.emit(windowId, handlerName, {
            type: 'intentResult',
            requestId,
            status: 'error',
            message: err instanceof Error ? err.message : 'Failed to save date/time settings.',
          });
        }
      }
      return;
    }
  }

  private async sendAppearanceInit(windowId: string): Promise<void> {
    this.appearanceWindowId = windowId;
    this.hasUnsavedAppearanceDraft = false;
    this.draftAppearance = null;
    const res = await this.safeGet<{ settings?: BackendAppearanceSettings }>('/settings/appearance');
    if (res?.settings) {
      const uiSettings = backendAppearanceToUiSettings(res.settings);
      this.persistedAppearance = { ...uiSettings };
      this.appearanceLoaded = true;
      this.ctx.applyAppearanceState(uiSettings, true);
    }
    const state = this.ctx.getAppearanceState();
    this.emit(windowId, 'basilAppearanceSettingsBridge', {
      type: 'init',
      protocolVersion: 1,
      revision: state.revision,
      settings: state.settings,
      availableFonts: [...AVAILABLE_APPEARANCE_FONTS],
      theme: state.theme,
      fonts: state.fonts,
    });
  }

  private async handleAppearanceIntent(
    windowId: string,
    type: string,
    body: Record<string, unknown>,
    requestId?: string,
  ): Promise<void> {
    if (type === 'openColorPicker') {
      const request = parseColorPickerRequest(body);
      if (!request) {
        // eslint-disable-next-line no-console
        console.warn('[BasilDesktop] Malformed Appearance intent: openColorPicker');
        return;
      }
      this.ctx.runWindowScript(windowId, buildColorPickerScript(request));
      return;
    }
    if (type === 'previewDraft' && body.draft && typeof body.draft === 'object') {
      const draft = body.draft as UiAppearanceSettings;
      if (!AVAILABLE_APPEARANCE_FONTS.includes(draft.preferredFont)) return;
      this.appearanceWindowId = windowId;
      this.draftAppearance = { ...draft };
      this.hasUnsavedAppearanceDraft = true;
      this.ctx.applyAppearanceState(draft, false);
      const { theme, fonts } = buildThemeFromAppearanceSettings(draft);
      this.emit(windowId, 'basilAppearanceSettingsBridge', { type: 'themeChanged', theme, fonts });
      return;
    }
    if (type === 'saveDraft' && body.draft && typeof body.draft === 'object') {
      const draft = body.draft as UiAppearanceSettings;
      if (!AVAILABLE_APPEARANCE_FONTS.includes(draft.preferredFont)) {
        if (requestId) this.emit(windowId, 'basilAppearanceSettingsBridge', { type: 'intentResult', requestId, status: 'error', message: 'Unrecognized font.' });
        return;
      }
      try {
        await this.ctx.api.putJson('/settings/appearance', uiAppearanceToBackendPayload(draft));
        this.persistedAppearance = { ...draft };
        this.appearanceLoaded = true;
        this.draftAppearance = { ...draft };
        this.hasUnsavedAppearanceDraft = false;
        this.ctx.applyAppearanceState(draft, true);
        const state = this.ctx.getAppearanceState();
        this.emit(windowId, 'basilAppearanceSettingsBridge', {
          type: 'snapshot',
          protocolVersion: 1,
          revision: state.revision,
          settings: state.settings,
          availableFonts: [...AVAILABLE_APPEARANCE_FONTS],
        });
        if (requestId) {
          this.emit(windowId, 'basilAppearanceSettingsBridge', {
            type: 'intentResult',
            requestId,
            status: 'success',
          });
        }
      } catch (err) {
        if (requestId) {
          this.emit(windowId, 'basilAppearanceSettingsBridge', {
            type: 'intentResult',
            requestId,
            status: 'error',
            message: err instanceof Error ? err.message : 'Failed to save appearance settings.',
          });
        }
      }
      return;
    }
    if (type === 'cancelDraft') {
      this.draftAppearance = { ...this.persistedAppearance };
      this.hasUnsavedAppearanceDraft = false;
      this.ctx.applyAppearanceState(this.persistedAppearance, true);
      const state = this.ctx.getAppearanceState();
      this.emit(windowId, 'basilAppearanceSettingsBridge', {
        type: 'snapshot',
        protocolVersion: 1,
        revision: state.revision,
        settings: state.settings,
        availableFonts: [...AVAILABLE_APPEARANCE_FONTS],
      });
      if (requestId) {
        this.emit(windowId, 'basilAppearanceSettingsBridge', { type: 'intentResult', requestId, status: 'success' });
      }
      return;
    }
    // `onResetDraft`: the defaults become an unsaved draft the person can still save or cancel; nothing is written here.
    if (type === 'resetDraft') {
      this.appearanceWindowId = windowId;
      this.draftAppearance = { ...DEFAULT_UI_APPEARANCE_SETTINGS };
      this.hasUnsavedAppearanceDraft = true;
      this.ctx.applyAppearanceState(DEFAULT_UI_APPEARANCE_SETTINGS, false);
      if (requestId) {
        this.emit(windowId, 'basilAppearanceSettingsBridge', { type: 'intentResult', requestId, status: 'success' });
      }
    }
  }

  private async sendAppearanceThemesInit(windowId: string, eventType: 'init' | 'snapshot' = 'init'): Promise<void> {
    const res = await this.safeGet<{ themes?: Array<Record<string, unknown>> }>('/settings/appearance/themes');
    const themes = (res?.themes ?? []).map((t) => ({
      id: String(t.id ?? ''),
      name: String(t.name ?? ''),
      backgroundColorRed: Number(t.background_color_red ?? 0.07),
      backgroundColorGreen: Number(t.background_color_green ?? 0.1),
      backgroundColorBlue: Number(t.background_color_blue ?? 0.23),
      primaryColorRed: Number(t.primary_color_red ?? 0.21),
      primaryColorGreen: Number(t.primary_color_green ?? 0.47),
      primaryColorBlue: Number(t.primary_color_blue ?? 0.89),
      secondaryColorRed: Number(t.secondary_color_red ?? 0.38),
      secondaryColorGreen: Number(t.secondary_color_green ?? 0.65),
      secondaryColorBlue: Number(t.secondary_color_blue ?? 0.98),
      textColorRed: Number(t.text_color_red ?? 0.97),
      textColorGreen: Number(t.text_color_green ?? 0.99),
      textColorBlue: Number(t.text_color_blue ?? 1.0),
      surfaceFinish: t.surface_finish === 'flat' || t.surface_finish === 'metal' ? t.surface_finish : 'metal_backdrop',
    }));
    this.emit(windowId, 'basilAppearanceThemesBridge', {
      type: eventType,
      ...(eventType === 'init' ? { protocolVersion: 1 } : {}),
      themes,
    });
  }

  private async handleAppearanceThemesIntent(
    windowId: string,
    type: string,
    body: Record<string, unknown>,
    requestId?: string,
  ): Promise<void> {
    try {
      if (type === 'saveTheme' && body.theme && typeof body.theme === 'object') {
        await this.ctx.api.postJson('/settings/appearance/themes', customThemeRequestBody(body.theme as Record<string, unknown>));
      } else if (type === 'updateTheme' && body.theme && typeof body.theme === 'object' && typeof body.themeId === 'string' && body.themeId !== '') {
        await this.ctx.api.putJson(`/settings/appearance/themes/${encodeURIComponent(body.themeId)}`, customThemeRequestBody(body.theme as Record<string, unknown>));
      } else if (type === 'deleteTheme' && typeof body.themeId === 'string' && body.themeId !== '') {
        await this.ctx.api.deleteJson(`/settings/appearance/themes/${encodeURIComponent(body.themeId)}`);
      } else {
        // A request this handler cannot read must fail, not report success for work it never did.
        throw new Error('The theme request was not understood.');
      }
      await this.sendAppearanceThemesInit(windowId, 'snapshot');
      if (requestId) {
        this.emit(windowId, 'basilAppearanceThemesBridge', { type: 'intentResult', requestId, status: 'success' });
      }
    } catch (err) {
      if (requestId) {
        this.emit(windowId, 'basilAppearanceThemesBridge', {
          type: 'intentResult',
          requestId,
          status: 'error',
          message: err instanceof Error ? err.message : 'Theme operation failed.',
        });
      }
    }
  }

  private async sendDateTimeInit(windowId: string, eventType: 'init' | 'snapshot' = 'init'): Promise<void> {
    const res = await this.safeGet<{ settings?: Record<string, unknown> }>('/settings/general');
    const s = res?.settings ?? {};
    if (res?.settings) this.ctx.dateDisplayChanged(res.settings);
    this.emit(windowId, 'basilDateTimeSettingsBridge', {
      type: eventType,
      ...(eventType === 'init' ? { protocolVersion: 1 } : {}),
      dateDisplayStyle: s.date_display_style ?? 'relative',
      dateFormat: s.date_format ?? 'system',
      timeFormat: s.time_format ?? 'system',
    });
  }


}
