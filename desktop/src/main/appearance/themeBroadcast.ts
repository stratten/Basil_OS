import type { BasilFontPayload, BasilThemePayload } from './themeCoordinator';
import type { WindowManager } from '../windows/windowManager';

/** Window kinds whose host object re-sends the appearance itself, in the shape its page expects. */
export type ThemeRefreshers = Partial<Record<string, () => void>>;

/** Kinds that follow the appearance through their own presentation coordinator rather than a per-window message. */
const COORDINATOR_THEMED_KINDS = new Set(['meetingNotetaker', 'meetingAnalysis', 'meetingCompanion', 'setupAssistant', 'permissions', 'setupResumeToast']);
const BOARD_KINDS = new Set(['basilBoard', 'boardTodos', 'boardPensieve', 'conversation', 'detachedConversation']);
const AGENT_TASK_KINDS = new Set(['agentTaskResult', 'detachedAgentTaskResult', 'filePreview']);
/** Pages whose `onThemeChanged(theme, fonts)` global takes the theme and fonts as two arguments. */
const THEME_GLOBAL_BY_KIND: Readonly<Record<string, string>> = {
  startupLoading: 'window.basilStartupLoadingWindow.onThemeChanged',
  backgroundJobQuit: 'window.basilQuitJobs.onThemeChanged',
  proactiveSuggestions: 'window.basilAmbientSuggestions.onThemeChanged',
  scheduledRuns: 'window.basilMiniPanel.onThemeChanged',
};

/** The theme colors each page sets on its root (`themeTokenMap` in `shared/theme/webTheme.ts`), keyed by the payload field. */
const BOOTSTRAP_THEME_TOKENS: ReadonlyArray<readonly [keyof BasilThemePayload, string]> = [
  ['backgroundPrimary', '--background-primary'],
  ['primary', '--primary'],
  ['secondary', '--secondary'],
  ['textPrimary', '--text-primary'],
  ['textSecondary', '--text-secondary'],
  ['textTertiary', '--text-tertiary'],
  ['recordingBase', '--recording-base'],
  ['recordingAccent', '--recording-accent'],
  ['successBase', '--success-base'],
  ['warningBase', '--warning-base'],
  ['errorBase', '--error-base'],
  ['processingBase', '--processing-base'],
  ['processingAccent', '--processing-accent'],
  ['readyBase', '--ready-base'],
  ['readyAccent', '--ready-accent'],
];

/** The current theme as root style properties, which the preload applies before a page's first paint so a new page never shows the stylesheet's light defaults while it waits for its init. */
export function themeBootstrapStyle(theme: BasilThemePayload): Record<string, string> {
  const style: Record<string, string> = { 'color-scheme': theme.isDark ? 'dark' : 'light' };
  for (const [field, property] of BOOTSTRAP_THEME_TOKENS) {
    const value = theme[field];
    if (typeof value === 'string' && value) style[property] = value;
  }
  return style;
}

/** Sends the current theme and fonts to every open window and embedded view, each in the form its page listens for. */
export function broadcastThemeToWindows(windowManager: WindowManager, theme: BasilThemePayload, fonts: BasilFontPayload, refreshers: ThemeRefreshers): void {
  for (const windowId of [...windowManager.listOpenWindowIds(), ...windowManager.listEmbeddedViewIds()]) {
    const kind = windowManager.getWindowKind(windowId);
    if (!kind) continue;
    if (BOARD_KINDS.has(kind)) {
      windowManager.callWindowGlobal(windowId, 'window.basilBoardBridge.onThemeChanged', [{ theme, fonts }]);
    } else if (AGENT_TASK_KINDS.has(kind)) {
      windowManager.callWindowGlobal(windowId, 'window.basilAgentTask.onThemeChanged', [theme, fonts]);
    } else if (kind === 'settings') {
      windowManager.callWindowGlobal(windowId, 'window.basilAppearanceSettings.onEvent', [{ type: 'themeChanged', theme, fonts }]);
    } else if (kind === 'agentTaskCapture') {
      windowManager.callWindowGlobal(windowId, 'window.basilAgentTaskCapture.onThemeChanged', [theme]);
      windowManager.callWindowGlobal(windowId, 'window.basilAgentTaskCapture.onFontsChanged', [fonts]);
      refreshers.agentTaskCapture?.();
    } else if (kind === 'voiceMode') {
      windowManager.callWindowGlobal(windowId, 'window.basilVoiceModePanel.onThemeChanged', [{ theme, fonts }]);
    } else if (kind in THEME_GLOBAL_BY_KIND) {
      windowManager.callWindowGlobal(windowId, THEME_GLOBAL_BY_KIND[kind], [theme, fonts]);
    } else if (kind in refreshers) {
      refreshers[kind]?.();
    } else if (!COORDINATOR_THEMED_KINDS.has(kind)) {
      console.warn(`[themeBroadcast] No theme route for window kind ${kind}`);
    }
  }
}
