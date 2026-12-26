import { describe, expect, it } from 'vitest'
import { lookKey, looksLikeTheme, themeMatchingLook } from './appearanceThemeMatch'
import type { CustomAppearanceTheme } from '../types'

const HARBOR: CustomAppearanceTheme = {
  id: 'custom-1',
  name: 'Harbor',
  backgroundColorRed: 0.1, backgroundColorGreen: 0.2, backgroundColorBlue: 0.3,
  primaryColorRed: 0.4, primaryColorGreen: 0.5, primaryColorBlue: 0.6,
  secondaryColorRed: 0.7, secondaryColorGreen: 0.8, secondaryColorBlue: 0.9,
  textColorRed: 1, textColorGreen: 0.95, textColorBlue: 0.9,
  surfaceFinish: 'metal',
}
const { id: _id, name: _name, ...HARBOR_LOOK } = HARBOR

describe('looksLikeTheme', () => {
  it('matches the same colors and finish, ignoring everything else a settings object carries', () => {
    expect(looksLikeTheme({ ...HARBOR_LOOK, textScale: 1.4, preferredFont: 'Menlo' } as never, HARBOR)).toBe(true)
  })

  it('matches colors that differ only by decimal noise from being stored', () => {
    expect(looksLikeTheme({ ...HARBOR_LOOK, primaryColorRed: 0.40001 }, HARBOR)).toBe(true)
  })

  it('does not match when any one color or the finish differs', () => {
    expect(looksLikeTheme({ ...HARBOR_LOOK, secondaryColorBlue: 0.8 }, HARBOR)).toBe(false)
    expect(looksLikeTheme({ ...HARBOR_LOOK, surfaceFinish: 'flat' }, HARBOR)).toBe(false)
  })
})

describe('themeMatchingLook', () => {
  it('finds the theme the colors came from, preferring the earliest saved, and none when nothing matches', () => {
    const copy = { ...HARBOR, id: 'custom-2', name: 'Harbor copy' }
    expect(themeMatchingLook(HARBOR_LOOK, [copy, HARBOR])?.id).toBe('custom-2')
    expect(themeMatchingLook({ ...HARBOR_LOOK, textColorRed: 0 }, [HARBOR])).toBeNull()
    expect(themeMatchingLook(HARBOR_LOOK, [])).toBeNull()
  })
})

describe('lookKey', () => {
  it('is the same for the same look and changes when a color or the finish changes', () => {
    expect(lookKey(HARBOR_LOOK)).toBe(lookKey({ ...HARBOR_LOOK }))
    expect(lookKey({ ...HARBOR_LOOK, primaryColorRed: 0.41 })).not.toBe(lookKey(HARBOR_LOOK))
    expect(lookKey({ ...HARBOR_LOOK, surfaceFinish: 'flat' })).not.toBe(lookKey(HARBOR_LOOK))
  })
})
