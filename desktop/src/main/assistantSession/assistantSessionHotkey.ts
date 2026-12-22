import type { BackendApiClient } from '../backend/backendApiClient';
import type { CaptureResult } from '../windowCapture/windowCaptureService';
import type { TextSelection } from './assistantSessionLogic';
import type { AssistantSessionWindowController } from './assistantSessionWindow';

export interface AssistantSessionHotkeyDeps {
  window: AssistantSessionWindowController;
  api: BackendApiClient;
  basilProcessId: number;
  frontmostApp: () => Promise<{ pid: number | null; name: string | null }>;
  detectSelection: () => Promise<TextSelection>;
  captureActiveWindow: () => Promise<CaptureResult>;
  captureRegion: () => Promise<CaptureResult>;
  deleteFile: (filePath: string) => void;
}

function hasValidCapture(result: CaptureResult): result is CaptureResult & { imagePath: string } {
  return result.success && result.imagePath !== null;
}

/** `ReasoningSettingsModel.useRegionSelection`; a failed read means the window capture. */
export function parseUseRegionSelection(raw: unknown): boolean {
  const settings = raw && typeof raw === 'object' ? (raw as { settings?: Record<string, unknown> }).settings : null;
  return settings?.use_region_selection === true;
}

/** `AssistantSessionSettings.resolvedDefaultInputMode`, or null when the settings could not be read. */
export function parseDefaultInputMode(raw: unknown): 'speak' | 'type' | null {
  const settings = raw && typeof raw === 'object' ? (raw as { settings?: Record<string, unknown> }).settings : null;
  if (!settings || typeof settings.default_input_modality !== 'string') return null;
  return settings.default_input_modality.toLowerCase() === 'type' ? 'type' : 'speak';
}

/** `preferences.assistant_session`'s push-to-talk switch and threshold, or null when either is missing. */
export function parsePushToTalk(raw: unknown): { enabled: boolean; thresholdMs: number } | null {
  const preferences = raw && typeof raw === 'object' ? (raw as { preferences?: Record<string, unknown> }).preferences : null;
  const settings = preferences?.assistant_session as Record<string, unknown> | undefined;
  if (!settings || typeof settings.enable_push_to_talk !== 'boolean' || typeof settings.push_to_talk_threshold_ms !== 'number') return null;
  return { enabled: settings.enable_push_to_talk, thresholdMs: settings.push_to_talk_threshold_ms };
}

/** Port of `HotkeyHandler_AssistantSession`: what the Dill hotkey does in each state of the widget. */
export class AssistantSessionHotkeys {
  private starting = false;

  constructor(private readonly deps: AssistantSessionHotkeyDeps) {}

  /** `handleAssistantSessionHotkey`. */
  async handlePress(): Promise<void> {
    const model = this.deps.window.model;
    if (model) {
      if (model.isRecording) {
        model.stopRecording();
        return;
      }
      if (model.assistantSessionStatus === 'completed' && !model.isRefinementMode) {
        const settings = await model.loadCompletionSettings();
        if (settings?.closeOnInsert) {
          await this.startNewSession();
          return;
        }
        model.enterRefinementMode();
        await model.startRefinementRecording();
        return;
      }
      if (model.isRefinementMode && !model.isRecording) {
        await model.startRefinementRecording();
        return;
      }
    }
    await this.startNewSession();
  }

  /** `handleAssistantSessionKeyRelease`: a hold at least as long as the threshold ends the recording. */
  async handleRelease(holdDurationMs: number): Promise<void> {
    let pushToTalk: { enabled: boolean; thresholdMs: number } | null;
    try {
      pushToTalk = parsePushToTalk(await this.deps.api.getJson<unknown>('/settings'));
    } catch {
      return;
    }
    if (!pushToTalk?.enabled || holdDurationMs < pushToTalk.thresholdMs) return;
    const model = this.deps.window.model;
    if (model?.isRecording) model.stopRecording();
  }

  /** The Escape branch of `setupEscapeKeyHandling`: a Dill recording is canceled outright. */
  handleEscape(): void {
    const model = this.deps.window.model;
    if (model?.isRecording) model.cancelOperation();
  }

  /** `startNewAssistantSessionSession`: remember where to paste, read the selection, capture, then start the flow on the open widget. */
  private async startNewSession(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    try {
      const frontmost = await this.deps.frontmostApp().catch(() => ({ pid: null, name: null }));
      const pasteSource = frontmost.pid !== null && frontmost.pid > 0 && frontmost.pid !== this.deps.basilProcessId ? frontmost : null;
      const useRegionSelection = this.deps.api
        .getJson<unknown>('/settings/models')
        .then(parseUseRegionSelection)
        .catch(() => false);
      const selection = await this.deps.detectSelection();
      let capture: CaptureResult;
      if (await useRegionSelection) {
        capture = await this.deps.captureRegion();
        if (!hasValidCapture(capture)) return;
        this.deps.window.show();
      } else {
        this.deps.window.show();
        capture = await this.deps.captureActiveWindow();
        if (!hasValidCapture(capture)) return;
      }
      await this.applyDefaultInputModality();
      const model = this.deps.window.model;
      if (!model) {
        this.deps.deleteFile(capture.imagePath);
        return;
      }
      model.detectedApplicationName = capture.appName;
      model.pasteSourceProcessId = pasteSource?.pid ?? null;
      model.pasteSourceApplicationName = pasteSource?.name || null;
      model.changed();
      this.starting = false;
      await model.startAssistantSessionFlow(capture.imagePath, selection);
      this.deps.deleteFile(capture.imagePath);
    } finally {
      this.starting = false;
    }
  }

  /** `applyDefaultInputModalityPreference`: set directly, since no session or recording exists yet to switch away from. */
  private async applyDefaultInputModality(): Promise<void> {
    const model = this.deps.window.model;
    if (!model) return;
    let mode: 'speak' | 'type' | null;
    try {
      mode = parseDefaultInputMode(await this.deps.api.getJson<unknown>('/settings/assistant-session'));
    } catch {
      return;
    }
    if (mode === null) return;
    model.inputMode = mode;
    model.publishWidgetSizeForCurrentModality();
  }
}
