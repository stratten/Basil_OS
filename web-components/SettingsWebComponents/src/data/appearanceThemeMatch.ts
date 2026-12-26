import type { AppearanceSettings, CustomAppearanceTheme } from '../types'

/** How far apart two color channels can be and still count as the same color. Colors travel through the backend as decimals, so an exact comparison could miss a theme that was never touched. */
const COLOR_TOLERANCE = 0.0005

/** What a custom theme captures: the four colors and the surface finish. Text size, font, and the other appearance settings are not part of a theme. */
export type ThemeLook = Pick<
  AppearanceSettings,
  | 'backgroundColorRed' | 'backgroundColorGreen' | 'backgroundColorBlue'
  | 'primaryColorRed' | 'primaryColorGreen' | 'primaryColorBlue'
  | 'secondaryColorRed' | 'secondaryColorGreen' | 'secondaryColorBlue'
  | 'textColorRed' | 'textColorGreen' | 'textColorBlue'
  | 'surfaceFinish'
>

const COLOR_KEYS = [
  'backgroundColorRed', 'backgroundColorGreen', 'backgroundColorBlue',
  'primaryColorRed', 'primaryColorGreen', 'primaryColorBlue',
  'secondaryColorRed', 'secondaryColorGreen', 'secondaryColorBlue',
  'textColorRed', 'textColorGreen', 'textColorBlue',
] as const

/** Whether the on-screen colors and finish are those of the theme. */
export function looksLikeTheme(look: ThemeLook, theme: CustomAppearanceTheme): boolean {
  return look.surfaceFinish === theme.surfaceFinish
    && COLOR_KEYS.every((key) => Math.abs(look[key] - theme[key]) <= COLOR_TOLERANCE)
}

/** The saved theme the colors and finish came from, when they still match one exactly. The first match wins, so themes saved earlier are preferred. */
export function themeMatchingLook(look: ThemeLook, themes: readonly CustomAppearanceTheme[]): CustomAppearanceTheme | null {
  return themes.find((theme) => looksLikeTheme(look, theme)) ?? null
}

/** A key for one exact set of colors and finish, so a choice made about it can be remembered until it changes. */
export function lookKey(look: ThemeLook): string {
  return `${look.surfaceFinish}:${COLOR_KEYS.map((key) => look[key].toFixed(4)).join(',')}`
}
