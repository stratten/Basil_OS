export { applyHostFonts, applyHostTheme } from '@shared/theme/webTheme'
import type { SharedReasoningModel } from '@shared/inputs/ReasoningModelPicker'
import type { FontConfig as SharedFontConfig, ThemeConfig as SharedThemeConfig } from '@shared/theme/webTheme'

export type ThemeConfig = SharedThemeConfig & {
  backgroundPrimary: string
  backgroundSecondary: string
  primary: string
  textPrimary: string
  textSecondary: string
}

export type FontConfig = SharedFontConfig & {
  fontFamily: string
  fontFamilyMedium: string
  fontFamilyBold: string
}

/** What the native host reports about the microphone, speaker, and audio connection. The web side owns every word the person reads. */
export type VoicePhase = 'off' | 'starting' | 'listening' | 'suspended' | 'reconnecting' | 'enrolling' | 'failed'
export type VoiceRoute = 'headphones' | 'speaker' | 'unknown'
export type VoiceRouteOverride = 'automatic' | 'headphones' | 'speaker'

export interface EnrollmentProgress {
  seconds: number
  targetSeconds: number
  prompt: string
}

export interface HostState {
  phase: VoicePhase
  /** The host's own message for a failed or paused session. */
  phaseDetail: string | null
  enrollment: EnrollmentProgress | null
  enrollmentResult: string | null
  route: VoiceRoute
  routeOverride: VoiceRouteOverride
  /** True while the person has muted Voice Mode: the Mac app has released the microphone, so dictation and other apps can use it, and Voice Mode hears nothing until it is unmuted. */
  muted: boolean
}

export const INITIAL_HOST_STATE: HostState = {
  phase: 'off',
  phaseDetail: null,
  enrollment: null,
  enrollmentResult: null,
  route: 'unknown',
  routeOverride: 'automatic',
  muted: false,
}

export interface InitMessage {
  theme: ThemeConfig
  fonts: FontConfig
  apiBaseUrl: string
  /** The backend's shared event bus, where the live feed arrives. */
  wsUrl: string
  state: HostState
}

export type HostCommand =
  | { type: 'start' }
  | { type: 'stop' }
  | { type: 'mute' }
  | { type: 'unmute' }
  | { type: 'startEnrollment' }
  | { type: 'setRouteOverride'; value: VoiceRouteOverride }

export type SwiftMessage = { type: 'rendererReady' } | { type: 'dismiss' } | { type: 'minimize' } | { type: 'collapse' } | { type: 'expand' } | { type: 'openExternalUrl'; url: string } | HostCommand

export type PackState = 'not_installed' | 'installing' | 'installed' | 'failed'

export interface PackStatus {
  state: PackState
  progress: number
  bytes_done: number
  bytes_total: number
  error: string | null
}

export type EntryMode = 'wake_word' | 'ambient'

export interface VoiceSettings {
  enabled: boolean
  entry_mode: EntryMode
  voice: string
  speech_rate: number
  speak_task_completions: boolean
  announce_approvals: boolean
  /** A reasoning model id for each role. An empty string is Automatic. */
  listening_model: string
  orchestrator_model: string
  spoken_approvals: boolean
  shadow_mode: boolean
}

export type ModelRole = 'listening_model' | 'orchestrator_model'

/** One reasoning model a role can use, as the app's own model list and shared model picker describe it. `category` is `local` when it runs on this Mac, `api` for a provider and `custom` for a custom endpoint. */
export type ReasoningModelOption = SharedReasoningModel

export interface Capabilities {
  local_asr: boolean
  local_reasoning: boolean
  ambient_allowed: boolean
  ambient_blockers: string[]
}

export interface VoiceModeStatus {
  pack: PackStatus
  settings: VoiceSettings
  enrolled: boolean
  capabilities: Capabilities
  session_active: boolean
  voices: string[]
}

export type ActionStatus = 'working' | 'done' | 'failed'

/** What Voice Mode is doing right now, in the order the backend works through a request. */
export type FeedPhase = 'idle' | 'hearing' | 'transcribing' | 'checking' | 'thinking' | 'working' | 'speaking' | 'error'

export interface TranscriptLine {
  id: string
  /** `overheard` is ambient speech Basil transcribed but did not act on, shown as it was heard. */
  role: 'user' | 'assistant' | 'overheard'
  text: string
  /** For an overheard line, why Basil passed over it. */
  note?: string
  /** Seconds since the epoch. */
  at: number
}

export interface ActionLine {
  id: string
  label: string
  status: ActionStatus
  at: number
  /** The agent task this action started, once the backend has said which one. */
  task_id: string | null
  /** That task's own status, in the words the rest of Basil uses for a task. Null for an action that is not a task. */
  task_status: string | null
  /** How the agent's own outcome check scored a finished task: success, partial or failure. A partial result is stored as failed, so this is what tells it apart. */
  task_outcome?: string | null
}

export interface ApprovalWaiting {
  approval_id: string
  summary: string
  reason: string
  /** True while Basil has read this approval back and is listening for approve or deny. */
  by_voice: boolean
}

/** What the running session is doing, from `/voice-mode/live`, and what the feed events keep it up to date with. */
export interface LiveSession {
  active: boolean
  /** The revision of the last change this state includes. A feed event at or below it is already included. */
  revision: number
  phase: FeedPhase
  transcript: TranscriptLine[]
  actions: ActionLine[]
  /** A yes or no question Basil is waiting on, or null. */
  question: string | null
  approvals: ApprovalWaiting[]
}

export const INACTIVE_LIVE_SESSION: LiveSession = { active: false, revision: 0, phase: 'idle', transcript: [], actions: [], question: null, approvals: [] }

/** The events Voice Mode publishes on the shared bus. Each carries the revision it was made at, except a status change, which only says to re-read the status. */
export type VoiceFeedEvent =
  | { event_type: 'voice_mode_phase'; revision: number; phase: FeedPhase }
  | { event_type: 'voice_mode_line'; revision: number; line: TranscriptLine }
  | { event_type: 'voice_mode_action'; revision: number; created: boolean; action: ActionLine }
  | { event_type: 'voice_mode_question'; revision: number; question: string | null }
  | { event_type: 'voice_mode_approval'; revision: number; resolved: boolean; approval: ApprovalWaiting }
  | { event_type: 'voice_mode_session_ended'; revision: number; reason: string }

export type VoiceStatusChangedEvent = { event_type: 'voice_mode_status_changed' }

/** An entry of a task's activity, as the shared activity trail reads it. */
export interface TaskActivityEntry {
  id?: string
  type: string
  content: string
  summary?: string
  detail_kind?: string
  metadata?: { raw_detail?: boolean; progress_step?: string }
}

/** Anything the panel receives on the bus. Task progress events carry the id of the task and a timeline entry. */
export type VoiceBusEvent = (VoiceFeedEvent | VoiceStatusChangedEvent | { event_type: string; agent_task_id?: string; timeline_entry?: TaskActivityEntry }) & { event_type: string }

export type SettingsUpdate = Partial<Omit<VoiceSettings, 'enabled'>>

export interface ShadowRecord {
  ts: string
  text?: string | null
  addressed?: boolean | null
  action?: string | null
  speaker_score?: number | null
}
