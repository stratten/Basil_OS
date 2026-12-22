import { describe, expect, it } from 'vitest';
import {
  backendAppearanceToUiSettings,
  buildThemeFromAppearanceSettings,
  buildThemePayload,
  rgbFloatToHex,
  uiAppearanceToBackendPayload,
} from './themeCoordinator';

describe('themeCoordinator', () => {
  it('converts backend RGB floats from /settings/appearance into the blue theme palette', () => {
    const ui = backendAppearanceToUiSettings({
      background_color_red: 0.0709251779736389,
      background_color_green: 0.10432000903519285,
      background_color_blue: 0.22791699626277573,
      primary_color_red: 0.21100852777444695,
      primary_color_green: 0.4699344845863317,
      primary_color_blue: 0.8893695758678611,
      secondary_color_red: 0.376,
      secondary_color_green: 0.647,
      secondary_color_blue: 0.98,
      text_color_red: 0.9699399998499855,
      text_color_green: 0.9902393003857255,
      text_color_blue: 1.0,
      surface_finish: 'metal_backdrop',
      text_scale: 1.1,
      preferred_font: 'Helvetica-Light',
    });

    const { theme, fonts } = buildThemeFromAppearanceSettings(ui);
    expect(theme.backgroundPrimary).toBe('#121A3A');
    expect(theme.primary).toBe('#3577E2');
    expect(theme.secondary).toBe('#5FA4F9');
    expect(theme.textPrimary).toBe('#F7FCFF');
    expect(theme.isDark).toBe(true);
    expect(theme.surfaceFinish).toBe('metal_backdrop');
    expect(theme.metallicSurface).toBe(true);
    expect(theme.textScale).toBe(1.1);
    expect(fonts.fontFamily).toBe('Helvetica-Light');
    expect(fonts.fontFamilyBold).toBe('Helvetica-Bold');
  });

  it('automatically converts raw snake_case appearance payloads passed into buildThemePayload', () => {
    const theme = buildThemePayload(
      {
        background_color_red: 0.0709251779736389,
        background_color_green: 0.10432000903519285,
        background_color_blue: 0.22791699626277573,
      },
      false,
    );
    expect(theme.backgroundPrimary).toBe('#121A3A');
    expect(theme.isDark).toBe(true);
  });

  it('round-trips UI appearance settings back to backend snake_case payload', () => {
    expect(rgbFloatToHex(1, 0, 0.5)).toBe('#FF007F');
    const ui = backendAppearanceToUiSettings({ surface_finish: 'flat', text_scale: 1.25 });
    const backend = uiAppearanceToBackendPayload(ui);
    expect(backend.surface_finish).toBe('flat');
    expect(backend.text_scale).toBe(1.25);
  });
});
