import { describe, expect, it, vi } from 'vitest';
import { broadcastThemeToWindows, themeBootstrapStyle } from './themeBroadcast';
import type { BasilFontPayload, BasilThemePayload } from './themeCoordinator';
import type { WindowManager } from '../windows/windowManager';

describe('broadcastThemeToWindows', () => {
  it('sends each window kind the message its page listens for', () => {
    const kinds: Record<string, string> = {
      basilBoard: 'basilBoard',
      'agentTaskResult:1': 'agentTaskResult',
      settings: 'settings',
      agentTaskCapture: 'agentTaskCapture',
      voiceMode: 'voiceMode',
      transcriptionWidget: 'transcriptionWidget',
      meetingNotetaker: 'meetingNotetaker',
      historyPanel: 'historyPanel',
      startupLoading: 'startupLoading',
      backgroundJobQuit: 'backgroundJobQuit',
      proactiveSuggestions: 'proactiveSuggestions',
      scheduledRuns: 'scheduledRuns',
      'conversation@basilBoard': 'conversation',
    };
    const calls: Array<[string, string, unknown[]]> = [];
    const dispatches: Array<[string, string]> = [];
    const windowManager = {
      listOpenWindowIds: () => Object.keys(kinds).filter((id) => !id.includes('@')),
      listEmbeddedViewIds: () => ['conversation@basilBoard'],
      getWindowKind: (id: string) => kinds[id] ?? null,
      callWindowGlobal: (id: string, path: string, args: unknown[]) => calls.push([id, path, args]),
      sendHostDispatchToWindow: (id: string, method: string) => dispatches.push([id, method]),
    } as unknown as WindowManager;
    const theme = { backgroundPrimary: '#000' } as unknown as BasilThemePayload;
    const fonts = { light: 'x' } as unknown as BasilFontPayload;
    const refreshers = { agentTaskCapture: vi.fn(), transcriptionWidget: vi.fn() };

    broadcastThemeToWindows(windowManager, theme, fonts, refreshers);

    expect(calls).toEqual([
      ['basilBoard', 'window.basilBoardBridge.onThemeChanged', [{ theme, fonts }]],
      ['agentTaskResult:1', 'window.basilAgentTask.onThemeChanged', [theme, fonts]],
      ['settings', 'window.basilAppearanceSettings.onEvent', [{ type: 'themeChanged', theme, fonts }]],
      ['agentTaskCapture', 'window.basilAgentTaskCapture.onThemeChanged', [theme]],
      ['agentTaskCapture', 'window.basilAgentTaskCapture.onFontsChanged', [fonts]],
      ['voiceMode', 'window.basilVoiceModePanel.onThemeChanged', [{ theme, fonts }]],
      ['startupLoading', 'window.basilStartupLoadingWindow.onThemeChanged', [theme, fonts]],
      ['backgroundJobQuit', 'window.basilQuitJobs.onThemeChanged', [theme, fonts]],
      ['proactiveSuggestions', 'window.basilAmbientSuggestions.onThemeChanged', [theme, fonts]],
      ['scheduledRuns', 'window.basilMiniPanel.onThemeChanged', [theme, fonts]],
      ['conversation@basilBoard', 'window.basilBoardBridge.onThemeChanged', [{ theme, fonts }]],
    ]);
    expect(refreshers.agentTaskCapture).toHaveBeenCalledTimes(1);
    expect(refreshers.transcriptionWidget).toHaveBeenCalledTimes(1);
    expect(dispatches).toEqual([]);
  });
});

describe('themeBootstrapStyle', () => {
  it('gives a new page the current theme colors and color scheme before its init arrives', () => {
    const theme = {
      isDark: true,
      backgroundPrimary: '#0E152E',
      textPrimary: '#F5F7FF',
      primary: '#4C8DFF',
      errorBase: '',
    } as unknown as BasilThemePayload;

    const style = themeBootstrapStyle(theme);

    expect(style).toEqual({
      'color-scheme': 'dark',
      '--background-primary': '#0E152E',
      '--text-primary': '#F5F7FF',
      '--primary': '#4C8DFF',
    });
    expect(themeBootstrapStyle({ ...theme, isDark: false })['color-scheme']).toBe('light');
  });
});
