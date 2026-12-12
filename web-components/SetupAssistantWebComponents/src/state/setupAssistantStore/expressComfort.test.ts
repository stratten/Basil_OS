import { describe, expect, it } from 'vitest'

import { initialState, reducer } from './reducer'

describe('express comfort in the setup store', () => {
  it('starts with no comfort level, which is the manual path', () => {
    expect(initialState.expressComfort).toBeNull()
  })

  it('records the chosen level without touching anything else', () => {
    const next = reducer(initialState, { type: 'set_express_comfort', expressComfort: 'all_in' })

    expect(next.expressComfort).toBe('all_in')
    expect({ ...next, expressComfort: null }).toEqual(initialState)
  })

  it('clears the level again', () => {
    const chosen = reducer(initialState, { type: 'set_express_comfort', expressComfort: 'balanced' })

    expect(reducer(chosen, { type: 'set_express_comfort', expressComfort: null }).expressComfort).toBeNull()
  })

  it('accepts the express stage', () => {
    expect(reducer(initialState, { type: 'set_stage', setupStage: 'express' }).setupStage).toBe('express')
  })
})

describe('leaving orientation', () => {
  it('returns to the given stage and drops what the abandoned orientation run produced', () => {
    const inOrientation = {
      ...initialState,
      setupStage: 'orientation' as const,
      isStreaming: true,
      observations: [{ id: 'o', label: 'Email', title: 't', detail: 'd', tone: 'email' as const }],
      messages: [{ id: 'm', role: 'user' as const, content: 'hello' }] as unknown as typeof initialState.messages,
    }

    const next = reducer(inOrientation, { type: 'leave_orientation', setupStage: 'intro_and_privacy' })

    expect(next.setupStage).toBe('intro_and_privacy')
    expect(next.observations).toEqual([])
    expect(next.messages).toEqual([])
    expect(next.isStreaming).toBe(false)
    expect(next.latestProgressNarration).toBeNull()
  })
})
