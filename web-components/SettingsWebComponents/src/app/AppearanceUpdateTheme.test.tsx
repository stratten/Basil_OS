// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AppearanceSettingsApp } from './AppearanceSettingsApp'
import { APPEARANCE_FIXTURE_SETTINGS } from '../fixtures/appearanceFixture'
import type { AppearanceNativeEvent, AppearanceThemesNativeEvent, CustomAppearanceTheme } from '../types'

let container: HTMLElement
let root: Root
let postMessage: ReturnType<typeof vi.fn>
let themesPostMessage: ReturnType<typeof vi.fn>

const HARBOR_THEME: CustomAppearanceTheme = {
  id: 'custom-0123456789abcdef0123456789abcdef',
  name: 'Harbor',
  backgroundColorRed: 0.1, backgroundColorGreen: 0.2, backgroundColorBlue: 0.3,
  primaryColorRed: 0.4, primaryColorGreen: 0.5, primaryColorBlue: 0.6,
  secondaryColorRed: 0.7, secondaryColorGreen: 0.8, secondaryColorBlue: 0.9,
  textColorRed: 1, textColorGreen: 0.95, textColorBlue: 0.9,
  surfaceFinish: 'metal',
}

function emit(event: AppearanceNativeEvent) {
  act(() => { window.basilAppearanceSettings!.onEvent(event) })
}
function emitThemes(event: AppearanceThemesNativeEvent) {
  act(() => { window.basilAppearanceThemes!.onEvent(event) })
}
function initEvent(overrides: Partial<typeof APPEARANCE_FIXTURE_SETTINGS> = {}) {
  return {
    type: 'init' as const,
    protocolVersion: 1 as const,
    revision: 1,
    settings: { ...APPEARANCE_FIXTURE_SETTINGS, ...overrides },
    availableFonts: ['Helvetica-Light'],
    theme: {
      backgroundPrimary: '#FFFFFF', backgroundSecondary: '#FFFFFF', backgroundTertiary: '#FFFFFF',
      primary: '#00308C', secondary: '#335599', textPrimary: '#000000', textSecondary: '#666666',
      textTertiary: '#999999', separatorColor: '#CCCCCC', fieldBorder: '#CCCCCC', recordingBase: '#8B0000',
      recordingAccent: '#FF6347', processingBase: '#7C3AED', processingAccent: '#DDD6FE', warningBase: '#FFA500',
    },
    fonts: { fontFamily: 'Helvetica-Light', fontFamilyMedium: 'Helvetica', fontFamilyBold: 'Helvetica-Bold' },
  }
}
/** Settings whose colors are exactly Harbor's. */
const HARBOR_SETTINGS = {
  backgroundColorRed: 0.1, backgroundColorGreen: 0.2, backgroundColorBlue: 0.3,
  primaryColorRed: 0.4, primaryColorGreen: 0.5, primaryColorBlue: 0.6,
  secondaryColorRed: 0.7, secondaryColorGreen: 0.8, secondaryColorBlue: 0.9,
  textColorRed: 1, textColorGreen: 0.95, textColorBlue: 0.9,
  surfaceFinish: 'metal' as const,
}
function buttonWithText(text: string) {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === text)
}
function chooseSwatch(label: string) {
  act(() => { container.querySelector<HTMLButtonElement>(`.appearance-preset-swatch[aria-label="${label}"]`)!.click() })
}
function pickPrimaryColor() {
  emit({ type: 'colorPicked', fieldId: 'primary', red: 1, green: 0, blue: 0 })
}
const offer = () => container.querySelector('.appearance-update-theme-offer')
const updateCalls = () => themesPostMessage.mock.calls.filter((call) => call[0].type === 'updateTheme')

beforeEach(() => {
  postMessage = vi.fn()
  themesPostMessage = vi.fn()
  window.webkit = {
    messageHandlers: {
      basilAppearanceSettingsBridge: { postMessage },
      basilDateTimeSettingsBridge: { postMessage: vi.fn() },
      basilAppearanceThemesBridge: { postMessage: themesPostMessage },
    },
  }
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<AppearanceSettingsApp />) })
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe('updating the theme the colors came from', () => {
  it('offers nothing while the colors still match the chosen theme, or when no theme was chosen', () => {
    emit(initEvent())
    emitThemes({ type: 'init', protocolVersion: 1, themes: [HARBOR_THEME] })
    pickPrimaryColor()
    expect(offer()).toBeNull()
    chooseSwatch('Harbor')
    expect(offer()).toBeNull()
  })

  it('offers to update the chosen theme once the colors are changed, and sends the new colors under the same name', () => {
    emit(initEvent())
    emitThemes({ type: 'init', protocolVersion: 1, themes: [HARBOR_THEME] })
    chooseSwatch('Harbor')
    pickPrimaryColor()
    expect(offer()?.textContent).toContain('started from the “Harbor” theme')

    act(() => { buttonWithText('Update “Harbor”')!.click() })
    const call = updateCalls()[0]
    expect(call[0].themeId).toBe(HARBOR_THEME.id)
    expect(call[0].theme).toMatchObject({ name: 'Harbor', primaryColorRed: 1, primaryColorGreen: 0, primaryColorBlue: 0, surfaceFinish: 'metal' })
    expect(buttonWithText('Updating…')?.disabled).toBe(true)
    expect(postMessage.mock.calls.some((c) => c[0].type === 'saveDraft')).toBe(false)

    emitThemes({ type: 'snapshot', themes: [{ ...HARBOR_THEME, primaryColorRed: 1, primaryColorGreen: 0, primaryColorBlue: 0 }] })
    emitThemes({ type: 'intentResult', requestId: call[0].requestId, status: 'success' })
    expect(offer()).toBeNull()
  })

  it('still offers it after the appearance itself is saved, because the theme is still out of date', () => {
    emit(initEvent())
    emitThemes({ type: 'init', protocolVersion: 1, themes: [HARBOR_THEME] })
    chooseSwatch('Harbor')
    pickPrimaryColor()
    const saveButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button.primary-button')).find((button) => button.closest('.appearance-update-theme-offer') === null)!
    act(() => { saveButton.click() })
    const saveCall = postMessage.mock.calls.find((c) => c[0].type === 'saveDraft')!
    emit({ type: 'snapshot', revision: 2, settings: saveCall[0].draft, availableFonts: ['Helvetica-Light'] } as AppearanceNativeEvent)
    emit({ type: 'intentResult', requestId: saveCall[0].requestId, status: 'success' } as AppearanceNativeEvent)
    expect(offer()).not.toBeNull()
  })

  it('stays quiet after Not now until the colors change again', () => {
    emit(initEvent())
    emitThemes({ type: 'init', protocolVersion: 1, themes: [HARBOR_THEME] })
    chooseSwatch('Harbor')
    pickPrimaryColor()
    act(() => { buttonWithText('Not now')!.click() })
    expect(offer()).toBeNull()
    expect(updateCalls()).toHaveLength(0)
    emit({ type: 'colorPicked', fieldId: 'primary', red: 0, green: 1, blue: 0 })
    expect(offer()).not.toBeNull()
  })

  it('stops offering when a preset is chosen, when Defaults is chosen, or when the theme is deleted', () => {
    emit(initEvent())
    emitThemes({ type: 'init', protocolVersion: 1, themes: [HARBOR_THEME] })
    chooseSwatch('Harbor')
    pickPrimaryColor()
    expect(offer()).not.toBeNull()
    chooseSwatch('Precursor')
    expect(offer()).toBeNull()

    chooseSwatch('Harbor')
    pickPrimaryColor()
    expect(offer()).not.toBeNull()
    emitThemes({ type: 'snapshot', themes: [] })
    expect(offer()).toBeNull()
  })

  it('knows the theme the saved colors still match when the page opens, whichever of the two arrives first', () => {
    emitThemes({ type: 'init', protocolVersion: 1, themes: [HARBOR_THEME] })
    emit(initEvent(HARBOR_SETTINGS))
    pickPrimaryColor()
    expect(offer()).not.toBeNull()
  })

  it('does not guess a theme when the saved colors match none', () => {
    emit(initEvent())
    emitThemes({ type: 'init', protocolVersion: 1, themes: [HARBOR_THEME] })
    pickPrimaryColor()
    expect(offer()).toBeNull()
  })

  it('shows the error and keeps the offer when the update fails', () => {
    emit(initEvent())
    emitThemes({ type: 'init', protocolVersion: 1, themes: [HARBOR_THEME] })
    chooseSwatch('Harbor')
    pickPrimaryColor()
    act(() => { buttonWithText('Update “Harbor”')!.click() })
    emitThemes({ type: 'intentResult', requestId: updateCalls()[0][0].requestId, status: 'error', message: 'Custom theme not found.' })
    expect(offer()?.querySelector('[role="alert"]')?.textContent).toBe('Custom theme not found.')
    expect(buttonWithText('Update “Harbor”')?.disabled).toBe(false)
  })
})
