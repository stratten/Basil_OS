import { describe, expect, it } from 'vitest'
import { INITIAL_HOST_STATE, type HostState } from '../types'
import { statusFixture } from './testFixtures'
import { ambientBlockerText, describeRecord, emptyFeedText, headline, isRunning, phaseDetail, voiceDisplayName } from './voiceModeText'

const listening = (state: Partial<HostState>): HostState => ({ ...INITIAL_HOST_STATE, phase: 'listening', ...state })

describe('headline', () => {
  it('names each phase', () => {
    expect(headline(INITIAL_HOST_STATE, null)).toBe('Voice Mode is off')
    expect(headline({ ...INITIAL_HOST_STATE, phase: 'suspended' }, null)).toBe('Paused during a meeting')
    expect(headline({ ...INITIAL_HOST_STATE, phase: 'reconnecting' }, null)).toBe('Reconnecting…')
    expect(headline({ ...INITIAL_HOST_STATE, phase: 'failed' }, null)).toBe('Voice Mode stopped')
  })

  it('names what the session is doing while it listens', () => {
    expect(headline(listening({}), null, 'hearing')).toBe('Hearing you')
    expect(headline(listening({}), null, 'transcribing')).toBe('Writing that down…')
    expect(headline(listening({}), null, 'checking')).toBe('Checking whether that was for Basil…')
    expect(headline(listening({}), null, 'thinking')).toBe('Thinking…')
    expect(headline(listening({}), null, 'working')).toBe('Working on it…')
    expect(headline(listening({}), null, 'speaking')).toBe('Speaking')
    expect(headline(listening({}), null, 'error')).toBe('Something went wrong')
  })

  it('tells the wake word and ambient idle states apart', () => {
    expect(headline(listening({}), statusFixture())).toBe('Listening for "Hey Basil"')
    expect(headline(listening({}), statusFixture({ settings: { ...statusFixture().settings, entry_mode: 'ambient' } }))).toBe('Listening')
  })
})

describe('empty feed text', () => {
  it('says how to start when Voice Mode is off and how to begin when it runs', () => {
    expect(emptyFeedText(INITIAL_HOST_STATE, null)).toBe('Voice Mode is off. Press Start to begin.')
    expect(emptyFeedText(listening({}), statusFixture())).toBe('Say "Hey Basil" and ask for something.')
    expect(emptyFeedText(listening({}), statusFixture({ settings: { ...statusFixture().settings, entry_mode: 'ambient' } }))).toContain('Just talk.')
  })
})

describe('phase text', () => {
  it('shows the host message only for a failed or paused session', () => {
    expect(phaseDetail({ ...INITIAL_HOST_STATE, phase: 'failed', phaseDetail: 'Microphone unavailable.' })).toBe('Microphone unavailable.')
    expect(phaseDetail(INITIAL_HOST_STATE)).toBeNull()
    expect(phaseDetail(listening({}))).toContain('Closing this window does not stop Voice Mode')
  })

  it('treats every active phase as running', () => {
    expect(isRunning(INITIAL_HOST_STATE)).toBe(false)
    expect(isRunning({ ...INITIAL_HOST_STATE, phase: 'failed' })).toBe(false)
    expect(isRunning({ ...INITIAL_HOST_STATE, phase: 'enrolling' })).toBe(true)
  })
})

describe('labels', () => {
  it('joins ambient blockers and passes unknown ones through', () => {
    const status = statusFixture({ capabilities: { local_asr: false, local_reasoning: true, ambient_allowed: false, ambient_blockers: ['asr_unavailable', 'new_blocker'] } })
    expect(ambientBlockerText(status)).toBe("Ambient transcribes everything you say, so it needs a local transcription model. Select one in Settings > Models > Transcription. new_blocker")
    expect(ambientBlockerText(statusFixture())).toBeNull()
  })

  it('writes voice names with accent and gender', () => {
    expect(voiceDisplayName('af_heart')).toBe('Heart (US, female)')
    expect(voiceDisplayName('bm_george')).toBe('George (UK, male)')
    expect(voiceDisplayName('custom')).toBe('custom')
  })

  it('describes a listening log entry, including an empty transcript', () => {
    expect(describeRecord({ ts: '2026-11-27T09:07:58.694753+00:00', text: 'what is 2 plus 2?', addressed: true, action: 'converse' })).toBe(
      '2026-11-27 09:07:58 UTC: "what is 2 plus 2?", addressed to Basil, action: converse',
    )
    expect(describeRecord({ ts: '2026-11-27T09:00:00Z', text: '' })).toBe('2026-11-27 09:00:00 UTC: no transcript, not addressed')
  })
})
