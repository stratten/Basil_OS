import { afterEach, describe, expect, it } from 'vitest'
import {
  applyHostDateDisplayPreferences,
  getDateDisplayPreferences,
} from './dateDisplayStore'
import { DEFAULT_DATE_DISPLAY_PREFERENCES } from './timestampDisplay'

afterEach(() => {
  applyHostDateDisplayPreferences(DEFAULT_DATE_DISPLAY_PREFERENCES)
})

describe('dateDisplayStore', () => {
  it('starts from the defaults when the host set nothing', () => {
    expect(getDateDisplayPreferences()).toEqual(DEFAULT_DATE_DISPLAY_PREFERENCES)
  })

  it('applies a host payload and fills the fields it left out', () => {
    applyHostDateDisplayPreferences({ style: 'absolute', dateFormat: 'ymd_numeric' })
    expect(getDateDisplayPreferences()).toEqual({ style: 'absolute', dateFormat: 'ymd_numeric', timeFormat: 'system' })
  })

  it('ignores unrecognized values instead of storing them', () => {
    applyHostDateDisplayPreferences({ style: 'absolute', dateFormat: 'dd-mm', timeFormat: '36h' })
    expect(getDateDisplayPreferences()).toEqual({ style: 'absolute', dateFormat: 'system', timeFormat: 'system' })
  })

  it('exposes the apply function to the host on window', () => {
    window.__basilApplyDateDisplay?.({ style: 'relative', dateFormat: 'dmy_text', timeFormat: '24h' })
    expect(getDateDisplayPreferences()).toEqual({ style: 'relative', dateFormat: 'dmy_text', timeFormat: '24h' })
  })

  it('keeps the same object when a push changes nothing, so subscribers do not re-render', () => {
    applyHostDateDisplayPreferences({ style: 'absolute' })
    const before = getDateDisplayPreferences()
    applyHostDateDisplayPreferences({ style: 'absolute' })
    expect(getDateDisplayPreferences()).toBe(before)
  })

  it('can be called without a payload, which restores the defaults', () => {
    applyHostDateDisplayPreferences({ style: 'absolute' })
    applyHostDateDisplayPreferences(undefined)
    expect(getDateDisplayPreferences()).toEqual(DEFAULT_DATE_DISPLAY_PREFERENCES)
  })
})
