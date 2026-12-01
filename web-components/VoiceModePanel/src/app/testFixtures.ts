import type { LiveSession, VoiceModeStatus } from '../types'

export function statusFixture(overrides: Partial<VoiceModeStatus> = {}): VoiceModeStatus {
  return {
    pack: { state: 'installed', progress: 1, bytes_done: 357826372, bytes_total: 357826372, error: null },
    settings: {
      enabled: false,
      entry_mode: 'wake_word',
      voice: 'af_heart',
      speech_rate: 1,
      speak_task_completions: true,
      announce_approvals: true,
      listening_model: '',
      orchestrator_model: '',
      spoken_approvals: false,
      shadow_mode: true,
    },
    enrolled: true,
    capabilities: { local_asr: true, local_reasoning: true, ambient_allowed: true, ambient_blockers: [] },
    session_active: false,
    voices: ['af_heart', 'bm_george'],
    ...overrides,
  }
}

export function liveFixture(overrides: Partial<LiveSession> = {}): LiveSession {
  return { active: true, revision: 1, phase: 'idle', transcript: [], actions: [], question: null, approvals: [], ...overrides }
}
