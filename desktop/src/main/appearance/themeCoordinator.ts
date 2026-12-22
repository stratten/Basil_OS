/**
 * Coordinates the Basil theme & font payloads across all Electron BrowserWindows.
 * Converts backend `/settings/appearance` RGB floats (0.0-1.0) into CSS hex colors,
 * computes luminance/contrast-derived tokens, and keeps Settings + app windows in sync.
 */

export interface BasilThemePayload {
  isDark: boolean;
  primary: string;
  secondary: string;
  backgroundPrimary: string;
  backgroundSecondary: string;
  backgroundTertiary: string;
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  textOnPrimary: string;
  textOnSecondary: string;
  separatorColor: string;
  fieldBackground: string;
  fieldBorder: string;
  recordingBase: string;
  recordingAccent: string;
  readyBase: string;
  readyAccent: string;
  processingBase: string;
  processingAccent: string;
  successBase: string;
  warningBase: string;
  warningText: string;
  errorBase: string;
  errorText: string;
  noticeBase: string;
  noticeText: string;
  surfaceFinish: 'flat' | 'metal' | 'metal_backdrop';
  metallicSurface: boolean;
  textScale: number;
  preferredFontName: string;
}

export interface BasilFontPayload {
  fontFamily: string;
  fontFamilyMedium: string;
  fontFamilyBold: string;
  fontFamilyMono: string;
}

export interface BackendAppearanceSettings {
  background_color_red?: number;
  background_color_green?: number;
  background_color_blue?: number;
  primary_color_red?: number;
  primary_color_green?: number;
  primary_color_blue?: number;
  secondary_color_red?: number;
  secondary_color_green?: number;
  secondary_color_blue?: number;
  text_color_red?: number;
  text_color_green?: number;
  text_color_blue?: number;
  surface_finish?: 'flat' | 'metal' | 'metal_backdrop';
  blueprint_reveal?: boolean;
  agent_task_chain_expansion?: 'single' | 'multiple';
  text_scale?: number;
  processing_color_red?: number;
  processing_color_green?: number;
  processing_color_blue?: number;
  processing_accent_color_red?: number;
  processing_accent_color_green?: number;
  processing_accent_color_blue?: number;
  preferred_font?: string;
}

export interface UiAppearanceSettings {
  backgroundColorRed: number;
  backgroundColorGreen: number;
  backgroundColorBlue: number;
  primaryColorRed: number;
  primaryColorGreen: number;
  primaryColorBlue: number;
  secondaryColorRed: number;
  secondaryColorGreen: number;
  secondaryColorBlue: number;
  textColorRed: number;
  textColorGreen: number;
  textColorBlue: number;
  surfaceFinish: 'flat' | 'metal' | 'metal_backdrop';
  blueprintReveal: boolean;
  agentTaskChainExpansion: 'single' | 'multiple';
  textScale: number;
  processingColorRed: number;
  processingColorGreen: number;
  processingColorBlue: number;
  processingAccentColorRed: number;
  processingAccentColorGreen: number;
  processingAccentColorBlue: number;
  preferredFont: string;
}

export const AVAILABLE_APPEARANCE_FONTS: readonly string[] = [
  'Helvetica-Light',
  'Helvetica',
  'Avenir-Light',
  'SF Pro Text',
  'Inter',
  'Arial',
  'Menlo',
];

export const GOLDEN_LIGHT_SYSTEM_TOKENS = Object.freeze({
  backgroundSecondary: '#F3F4F6',
  backgroundTertiary: '#E5E7EB',
  separatorColor: 'rgba(15, 23, 42, 0.12)',
  fieldBackground: '#FFFFFF',
  fieldBorder: 'rgba(15, 23, 42, 0.18)',
});

export const GOLDEN_DARK_SYSTEM_TOKENS = Object.freeze({
  backgroundSecondary: '#1E2025',
  backgroundTertiary: '#262932',
  separatorColor: 'rgba(255, 255, 255, 0.12)',
  fieldBackground: '#16181D',
  fieldBorder: 'rgba(255, 255, 255, 0.18)',
});

/** `AestheticSystem.Colors` fixed state colors, as `AestheticWebPayload.colorToHex` publishes them. */
export const SWIFT_FIXED_STATE_COLORS = Object.freeze({
  recordingBase: '#8B0000',
  recordingAccent: '#FF6246',
  readyBase: '#338737',
  readyAccent: '#C7F0CB',
  successBase: '#338737',
  warningBase: '#FFA500',
  errorBase: '#9B1B1B',
});

/** The macOS system colors `AestheticWebPayload` resolves under `.aqua` and `.darkAqua`: `Color.secondary`, `Color.gray`, `controlBackgroundColor`, `textBackgroundColor`, and `separatorColor`. */
export const SWIFT_AQUA_TOKENS = Object.freeze({
  textSecondary: 'rgba(0, 0, 0, 0.757)',
  textTertiary: '#68686D',
  backgroundSecondary: '#FFFFFF',
  backgroundTertiary: '#FFFFFF',
  separatorColor: 'rgba(0, 0, 0, 0.349)',
});

export const SWIFT_DARK_AQUA_TOKENS = Object.freeze({
  textSecondary: 'rgba(255, 255, 255, 0.698)',
  textTertiary: '#98989D',
  backgroundSecondary: '#202020',
  backgroundTertiary: '#202020',
  separatorColor: 'rgba(255, 255, 255, 0.298)',
});

export const DEFAULT_UI_APPEARANCE_SETTINGS: UiAppearanceSettings = {
  backgroundColorRed: 0.0709251779736389,
  backgroundColorGreen: 0.10432000903519285,
  backgroundColorBlue: 0.22791699626277573,
  primaryColorRed: 0.21100852777444695,
  primaryColorGreen: 0.4699344845863317,
  primaryColorBlue: 0.8893695758678611,
  secondaryColorRed: 0.376,
  secondaryColorGreen: 0.647,
  secondaryColorBlue: 0.98,
  textColorRed: 0.9699399998499855,
  textColorGreen: 0.9902393003857255,
  textColorBlue: 1.0,
  surfaceFinish: 'metal_backdrop',
  blueprintReveal: true,
  agentTaskChainExpansion: 'single',
  textScale: 1.0,
  processingColorRed: 0.486,
  processingColorGreen: 0.227,
  processingColorBlue: 0.929,
  processingAccentColorRed: 0.867,
  processingAccentColorGreen: 0.839,
  processingAccentColorBlue: 0.996,
  preferredFont: 'Helvetica-Light',
};

function clampUnit(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

/** Same conversion as `AestheticWebPayload.colorToHex`, which truncates each component (`Int(component * 255)`) rather than rounding it. */
export function rgbFloatToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) =>
    Math.max(0, Math.min(255, Math.trunc(v * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`.toUpperCase();
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null;
  return [
    parseInt(cleaned.slice(0, 2), 16) / 255,
    parseInt(cleaned.slice(2, 4), 16) / 255,
    parseInt(cleaned.slice(4, 6), 16) / 255,
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const linearize = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function mixHex(baseHex: string, tintHex: string, tintWeight: number): string {
  const a = parseHexRgb(baseHex);
  const b = parseHexRgb(tintHex);
  if (!a || !b) return baseHex;
  const w = Math.max(0, Math.min(1, tintWeight));
  return rgbFloatToHex(
    a[0] * (1 - w) + b[0] * w,
    a[1] * (1 - w) + b[1] * w,
    a[2] * (1 - w) + b[2] * w,
  );
}

function rgbaFromHex(hex: string, alpha: number): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) return hex;
  return `rgba(${Math.round(rgb[0] * 255)}, ${Math.round(rgb[1] * 255)}, ${Math.round(rgb[2] * 255)}, ${alpha})`;
}

function contrastOnColor(hex: string): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) return '#FFFFFF';
  const lum = relativeLuminance(rgb);
  const whiteContrast = 1.05 / (lum + 0.05);
  return whiteContrast >= 3 ? '#FFFFFF' : '#000000';
}

export function buildFontPayload(preferredFont?: string): BasilFontPayload {
  const name = (preferredFont || 'Helvetica-Light').trim() || 'Helvetica-Light';
  const mediumName = name.endsWith('-Light') ? name.replace(/-Light$/, '') : name;
  const boldName = name.endsWith('-Light')
    ? name.replace(/-Light$/, '-Bold')
    : name === 'Helvetica'
      ? 'Helvetica-Bold'
      : name;
  return {
    fontFamily: name,
    fontFamilyMedium: mediumName,
    fontFamilyBold: boldName,
    fontFamilyMono: 'Menlo',
  };
}

export function backendAppearanceToUiSettings(
  raw?: BackendAppearanceSettings | null,
): UiAppearanceSettings {
  const d = DEFAULT_UI_APPEARANCE_SETTINGS;
  const r = raw ?? {};
  const finish =
    r.surface_finish === 'flat' || r.surface_finish === 'metal' || r.surface_finish === 'metal_backdrop'
      ? r.surface_finish
      : d.surfaceFinish;
  const chainExpansion =
    r.agent_task_chain_expansion === 'single' || r.agent_task_chain_expansion === 'multiple'
      ? r.agent_task_chain_expansion
      : d.agentTaskChainExpansion;
  const textScale =
    typeof r.text_scale === 'number' && Number.isFinite(r.text_scale)
      ? Math.max(0.9, Math.min(1.4, r.text_scale))
      : d.textScale;

  return {
    backgroundColorRed: clampUnit(r.background_color_red, d.backgroundColorRed),
    backgroundColorGreen: clampUnit(r.background_color_green, d.backgroundColorGreen),
    backgroundColorBlue: clampUnit(r.background_color_blue, d.backgroundColorBlue),
    primaryColorRed: clampUnit(r.primary_color_red, d.primaryColorRed),
    primaryColorGreen: clampUnit(r.primary_color_green, d.primaryColorGreen),
    primaryColorBlue: clampUnit(r.primary_color_blue, d.primaryColorBlue),
    secondaryColorRed: clampUnit(r.secondary_color_red, d.secondaryColorRed),
    secondaryColorGreen: clampUnit(r.secondary_color_green, d.secondaryColorGreen),
    secondaryColorBlue: clampUnit(r.secondary_color_blue, d.secondaryColorBlue),
    textColorRed: clampUnit(r.text_color_red, d.textColorRed),
    textColorGreen: clampUnit(r.text_color_green, d.textColorGreen),
    textColorBlue: clampUnit(r.text_color_blue, d.textColorBlue),
    surfaceFinish: finish,
    blueprintReveal: typeof r.blueprint_reveal === 'boolean' ? r.blueprint_reveal : d.blueprintReveal,
    agentTaskChainExpansion: chainExpansion,
    textScale,
    processingColorRed: clampUnit(r.processing_color_red, d.processingColorRed),
    processingColorGreen: clampUnit(r.processing_color_green, d.processingColorGreen),
    processingColorBlue: clampUnit(r.processing_color_blue, d.processingColorBlue),
    processingAccentColorRed: clampUnit(r.processing_accent_color_red, d.processingAccentColorRed),
    processingAccentColorGreen: clampUnit(r.processing_accent_color_green, d.processingAccentColorGreen),
    processingAccentColorBlue: clampUnit(r.processing_accent_color_blue, d.processingAccentColorBlue),
    preferredFont:
      typeof r.preferred_font === 'string' && r.preferred_font.trim()
        ? r.preferred_font.trim()
        : d.preferredFont,
  };
}

export function uiAppearanceToBackendPayload(
  ui: UiAppearanceSettings,
): Required<BackendAppearanceSettings> {
  return {
    background_color_red: ui.backgroundColorRed,
    background_color_green: ui.backgroundColorGreen,
    background_color_blue: ui.backgroundColorBlue,
    primary_color_red: ui.primaryColorRed,
    primary_color_green: ui.primaryColorGreen,
    primary_color_blue: ui.primaryColorBlue,
    secondary_color_red: ui.secondaryColorRed,
    secondary_color_green: ui.secondaryColorGreen,
    secondary_color_blue: ui.secondaryColorBlue,
    text_color_red: ui.textColorRed,
    text_color_green: ui.textColorGreen,
    text_color_blue: ui.textColorBlue,
    surface_finish: ui.surfaceFinish,
    blueprint_reveal: ui.blueprintReveal,
    agent_task_chain_expansion: ui.agentTaskChainExpansion,
    text_scale: ui.textScale,
    processing_color_red: ui.processingColorRed,
    processing_color_green: ui.processingColorGreen,
    processing_color_blue: ui.processingColorBlue,
    processing_accent_color_red: ui.processingAccentColorRed,
    processing_accent_color_green: ui.processingAccentColorGreen,
    processing_accent_color_blue: ui.processingAccentColorBlue,
    preferred_font: ui.preferredFont,
  };
}

export function buildThemeFromAppearanceSettings(
  settings: UiAppearanceSettings,
): { theme: BasilThemePayload; fonts: BasilFontPayload } {
  const backgroundPrimary = rgbFloatToHex(
    settings.backgroundColorRed,
    settings.backgroundColorGreen,
    settings.backgroundColorBlue,
  );
  const primary = rgbFloatToHex(
    settings.primaryColorRed,
    settings.primaryColorGreen,
    settings.primaryColorBlue,
  );
  const secondary = rgbFloatToHex(
    settings.secondaryColorRed,
    settings.secondaryColorGreen,
    settings.secondaryColorBlue,
  );
  const textPrimary = rgbFloatToHex(
    settings.textColorRed,
    settings.textColorGreen,
    settings.textColorBlue,
  );
  const processingBase = rgbFloatToHex(
    settings.processingColorRed,
    settings.processingColorGreen,
    settings.processingColorBlue,
  );
  const processingAccent = rgbFloatToHex(
    settings.processingAccentColorRed,
    settings.processingAccentColorGreen,
    settings.processingAccentColorBlue,
  );

  // `AestheticWebPayload.semanticAppearance(for:)`: plain (not linearized) luminance of the background, dark below 0.5.
  const isDark =
    0.2126 * settings.backgroundColorRed + 0.7152 * settings.backgroundColorGreen + 0.0722 * settings.backgroundColorBlue < 0.5;
  const system = isDark ? SWIFT_DARK_AQUA_TOKENS : SWIFT_AQUA_TOKENS;
  const textSecondary = system.textSecondary;
  const textTertiary = system.textTertiary;
  const backgroundSecondary = system.backgroundSecondary;
  const backgroundTertiary = system.backgroundTertiary;
  const separatorColor = system.separatorColor;
  // `fieldBorder` is `secondary.opacity(0.2)`, but `colorToHex` drops the alpha, so Swift publishes the opaque secondary.
  const fieldBorder = secondary;

  const theme = buildThemePayload(
    {
      isDark,
      primary,
      secondary,
      backgroundPrimary,
      backgroundSecondary,
      backgroundTertiary,
      textPrimary,
      textSecondary,
      textTertiary,
      textOnPrimary: contrastOnColor(primary),
      textOnSecondary: contrastOnColor(secondary),
      separatorColor,
      fieldBackground: backgroundSecondary,
      fieldBorder,
      processingBase,
      processingAccent,
      surfaceFinish: settings.surfaceFinish,
      metallicSurface: settings.surfaceFinish !== 'flat',
      textScale: settings.textScale,
      preferredFontName: settings.preferredFont,
    },
    isDark,
  );

  return { theme, fonts: buildFontPayload(settings.preferredFont) };
}

export function buildThemePayload(
  raw: Partial<BasilThemePayload> & BackendAppearanceSettings,
  systemPrefersDark: boolean,
): BasilThemePayload {
  // If this payload carries backend snake_case RGB floats, convert them automatically.
  if (
    typeof raw.background_color_red === 'number' &&
    typeof raw.background_color_green === 'number' &&
    typeof raw.background_color_blue === 'number'
  ) {
    return buildThemeFromAppearanceSettings(backendAppearanceToUiSettings(raw)).theme;
  }

  const isDark = raw.isDark ?? systemPrefersDark;
  const sys = isDark ? GOLDEN_DARK_SYSTEM_TOKENS : GOLDEN_LIGHT_SYSTEM_TOKENS;
  const surfaceFinish =
    raw.surfaceFinish === 'flat' || raw.surfaceFinish === 'metal' || raw.surfaceFinish === 'metal_backdrop'
      ? raw.surfaceFinish
      : raw.metallicSurface
        ? 'metal_backdrop'
        : 'flat';

  return {
    isDark,
    primary: raw.primary ?? '#0F172A',
    secondary: raw.secondary ?? '#2563EB',
    backgroundPrimary: raw.backgroundPrimary ?? (isDark ? '#111318' : '#FFFFFF'),
    backgroundSecondary: raw.backgroundSecondary ?? sys.backgroundSecondary,
    backgroundTertiary: raw.backgroundTertiary ?? sys.backgroundTertiary,
    textPrimary: raw.textPrimary ?? (isDark ? '#F8FAFC' : '#0F172A'),
    textSecondary: raw.textSecondary ?? (isDark ? '#CBD5E1' : '#334155'),
    textTertiary: raw.textTertiary ?? (isDark ? '#94A3B8' : '#64748B'),
    textOnPrimary: raw.textOnPrimary ?? '#FFFFFF',
    textOnSecondary: raw.textOnSecondary ?? '#FFFFFF',
    separatorColor: raw.separatorColor ?? sys.separatorColor,
    fieldBackground: raw.fieldBackground ?? sys.fieldBackground,
    fieldBorder: raw.fieldBorder ?? sys.fieldBorder,
    recordingBase: raw.recordingBase ?? SWIFT_FIXED_STATE_COLORS.recordingBase,
    recordingAccent: raw.recordingAccent ?? SWIFT_FIXED_STATE_COLORS.recordingAccent,
    readyBase: raw.readyBase ?? SWIFT_FIXED_STATE_COLORS.readyBase,
    readyAccent: raw.readyAccent ?? SWIFT_FIXED_STATE_COLORS.readyAccent,
    processingBase: raw.processingBase ?? '#7B39ED',
    processingAccent: raw.processingAccent ?? '#DDD5FD',
    successBase: raw.successBase ?? SWIFT_FIXED_STATE_COLORS.successBase,
    warningBase: raw.warningBase ?? SWIFT_FIXED_STATE_COLORS.warningBase,
    warningText: raw.warningText ?? '#92400E',
    errorBase: raw.errorBase ?? SWIFT_FIXED_STATE_COLORS.errorBase,
    errorText: raw.errorText ?? '#991B1B',
    noticeBase: raw.noticeBase ?? '#1D4ED8',
    noticeText: raw.noticeText ?? '#1E40AF',
    surfaceFinish,
    metallicSurface: raw.metallicSurface ?? surfaceFinish !== 'flat',
    textScale: typeof raw.textScale === 'number' && Number.isFinite(raw.textScale) ? raw.textScale : 1.0,
    preferredFontName: raw.preferredFontName ?? 'Helvetica-Light',
  };
}
