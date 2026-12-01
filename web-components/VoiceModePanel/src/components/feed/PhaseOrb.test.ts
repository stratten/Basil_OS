import { describe, expect, it } from 'vitest'
import { INITIAL_HOST_STATE, type HostState, type VoicePhase } from '../../types'
import { bubbleColorsFor, bubbleModeFor } from './PhaseOrb'

const host = (phase: VoicePhase): HostState => ({ ...INITIAL_HOST_STATE, phase })

describe('the orb for a session that is not listening', () => {
  it('is busy while the session starts, reconnects or enrolls, and rests when it is off, suspended or failed', () => {
    for (const phase of ['starting', 'reconnecting', 'enrolling'] as const) expect(bubbleModeFor(host(phase), 'idle')).toBe('processing')
    for (const phase of ['off', 'suspended', 'failed'] as const) expect(bubbleModeFor(host(phase), 'idle')).toBe('ambient')
  })

  it('never looks ready: a failed session is the error red and an off or suspended one is neutral', () => {
    expect(bubbleColorsFor('ambient', host('failed')).baseColor).toBe('var(--error-base)')
    for (const phase of ['off', 'suspended'] as const) expect(bubbleColorsFor('ambient', host(phase)).baseColor).toBe('var(--text-secondary)')
    expect(bubbleColorsFor('processing', host('starting')).baseColor).toBe('var(--processing-base)')
  })
})

describe('the orb for a listening session', () => {
  it('is red while the person is heard, purple while Basil takes something in, works or speaks, and green when ready', () => {
    const listening = host('listening')
    expect(bubbleColorsFor(bubbleModeFor(listening, 'hearing'), listening).baseColor).toBe('var(--recording-base)')
    for (const phase of ['transcribing', 'checking', 'thinking', 'working', 'speaking'] as const) {
      expect(bubbleColorsFor(bubbleModeFor(listening, phase), listening).baseColor).toBe('var(--processing-base)')
    }
    expect(bubbleColorsFor(bubbleModeFor(listening, 'idle'), listening).baseColor).toBe('var(--ready-base)')
  })
})
