import { getDateDisplayPreferences } from '@shared/format/dateDisplayStore'
import { formatTimeOfDayForDisplay, type DateDisplayPreferences } from '@shared/format/timestampDisplay'
import type { ActionStatus, FeedPhase, HostState, ModelRole, ShadowRecord, TranscriptLine, VoiceModeStatus, VoiceRoute } from '../types'

export const DOWNLOAD_SIZE_DESCRIPTION = 'about 358 MB'
export const PREVIEW_SENTENCE = 'Hi, this is how I sound. Your build finished, and I have two suggestions for what to do next.'

const RUNNING_PHASES = new Set(['starting', 'listening', 'suspended', 'reconnecting', 'enrolling'])

export function isRunning(host: HostState): boolean {
  return RUNNING_PHASES.has(host.phase)
}

export function isAmbient(status: VoiceModeStatus | null): boolean {
  return status?.settings.entry_mode === 'ambient'
}

/** Whether Voice Mode can be started now: the voice pack is installed, no voiceprint setup or other command is under way, and Ambient is not chosen where it is not allowed. */
export function canStartVoiceMode(host: HostState, status: VoiceModeStatus | null, busy: boolean): boolean {
  if (status?.pack.state !== 'installed') return false
  const blockedByAmbient = isAmbient(status) && !status.capabilities.ambient_allowed
  return host.phase !== 'enrolling' && !busy && !blockedByAmbient
}

/** Whether the Mute control is offered: while Voice Mode is running, except during a voiceprint setup and while a meeting has paused it. A muted session offers Unmute. */
export function canToggleMute(host: HostState): boolean {
  return isRunning(host) && host.phase !== 'enrolling' && (host.phase !== 'suspended' || host.muted)
}

export const STOPPED_STRIP_TEXT = 'Voice Mode stopped. This conversation stays here to review until you start again or close the window.'
export const MUTED_HEADLINE = 'Muted'
export const MUTED_DETAIL = 'Voice Mode has released the microphone, so dictation and other apps can use it. Press Unmute to resume listening.'

/** The one line that says what Voice Mode is doing. While it listens, the backend's own phase says what it is doing with the speech. */
export function headline(host: HostState, status: VoiceModeStatus | null, phase: FeedPhase = 'idle'): string {
  switch (host.phase) {
    case 'off': return 'Voice Mode is off'
    case 'starting': return 'Starting Voice Mode…'
    case 'reconnecting': return 'Reconnecting…'
    case 'enrolling': return 'Setting up your voiceprint'
    case 'suspended': return host.muted ? MUTED_HEADLINE : 'Paused during a meeting'
    case 'failed': return 'Voice Mode stopped'
    case 'listening':
      switch (phase) {
        case 'hearing': return 'Hearing you'
        case 'transcribing': return 'Writing that down…'
        case 'checking': return 'Checking whether that was for Basil…'
        case 'thinking': return 'Thinking…'
        case 'working': return 'Working on it…'
        case 'speaking': return 'Speaking'
        case 'error': return 'Something went wrong'
        case 'idle': return isAmbient(status) ? 'Listening' : 'Listening for "Hey Basil"'
      }
  }
}

export function phaseDetail(host: HostState): string | null {
  switch (host.phase) {
    case 'failed':
      return host.phaseDetail
    case 'suspended':
      return host.muted ? MUTED_DETAIL : host.phaseDetail
    case 'listening':
    case 'starting':
    case 'reconnecting':
      return 'Closing this window does not stop Voice Mode. Use Stop here, or ask Basil to end voice mode.'
    default:
      return null
  }
}

export function routeDescription(route: VoiceRoute): string {
  switch (route) {
    case 'headphones': return 'Headphones detected. This is the best setup: Basil can be interrupted at any moment and cannot hear itself.'
    case 'speaker': return 'Speakers in use. Basil may hear itself, so interrupting it takes a moment longer. Headphones work best.'
    case 'unknown': return 'Output device not recognized (for example Bluetooth). Choose Headphones or Speakers above if you know which it is.'
  }
}

const BLOCKER_TEXT: Record<string, string> = {
  pack_missing: 'Download Voice Mode first.',
  asr_unavailable: 'Ambient transcribes everything you say, so it needs a local transcription model. Select one in Settings > Models > Transcription.',
  local_reasoning_required: "Install a local reasoning model in Basil's model settings, or choose a model for the listening check under Models.",
}

/** Shown, never enforced: ambient listening works without a voiceprint, but it cannot then tell the user's voice from anyone else's. */
export const AMBIENT_WITHOUT_VOICEPRINT_WARNING =
  "No voiceprint is set up, so Basil can't tell your voice from anyone else's. Ambient listening works best in a quiet place where you are the only one talking. If other people or audio are nearby, Basil may respond to them: set up a voiceprint below to limit it to your voice."

export function ambientBlockerText(status: VoiceModeStatus): string | null {
  const blockers = status.capabilities.ambient_blockers
  if (blockers.length === 0) return null
  return blockers.map((blocker) => BLOCKER_TEXT[blocker] ?? blocker).join(' ')
}

/** "af_heart" becomes "Heart (US, female)": the first letter of the prefix is the accent, the second the voice's gender. */
export function voiceDisplayName(identifier: string): string {
  const separator = identifier.indexOf('_')
  const prefix = separator === 2 ? identifier.slice(0, 2) : ''
  if (!prefix) return identifier
  const name = identifier.slice(3)
  const accent = prefix[0] === 'b' ? 'UK' : 'US'
  const gender = prefix[1] === 'm' ? 'male' : 'female'
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} (${accent}, ${gender})`
}

export function describeRecord(record: ShadowRecord): string {
  const time = record.ts.slice(0, 19).replace('T', ' ')
  const heard = record.text ? `"${record.text}"` : 'no transcript'
  const decision = record.addressed === true ? 'addressed to Basil' : 'not addressed'
  const action = record.action ? `, action: ${record.action}` : ''
  return `${time} UTC: ${heard}, ${decision}${action}`
}

export function actionStatusText(status: ActionStatus): string {
  switch (status) {
    case 'working': return 'Working…'
    case 'done': return 'Done'
    case 'failed': return "Didn't work"
  }
}

export function speakerName(role: Exclude<TranscriptLine['role'], 'overheard'>): string {
  return role === 'user' ? 'You' : 'Basil'
}

export const MODELS_INTRO =
  'Choose the reasoning model for each part of Voice Mode. Any model you can use is listed, on this Mac or from a provider. Automatic keeps everything on this Mac. Stopping a task always needs your spoken yes, whatever model you choose.'

export const MODELS_UNAVAILABLE = 'Basil could not list the reasoning models, so these choices cannot be changed right now.'

export const ALL_ROLES_LABEL = 'Both'

export const ALL_ROLES_MIXED_LABEL = 'Different for each'

export const AUTOMATIC_LABEL = 'Automatic'

export interface ModelRoleText {
  label: string
  description: string
  /** What is sent to a provider model when this role uses one. */
  providerWarning: (modelLabel: string) => string
}

export const MODEL_ROLE_TEXT: Record<ModelRole, ModelRoleText> = {
  listening_model: {
    label: 'Listening check',
    description: 'Decides whether speech heard during ambient listening is meant for Basil. It only answers yes or no. Automatic is a model on this Mac.',
    providerWarning: (model) => `Everything Basil hears while listening, including conversations that are not meant for it, is sent to ${model}. A model on this Mac keeps that private.`,
  },
  orchestrator_model: {
    label: 'Orchestrator',
    description: 'Works out what you ask, runs the tool calls and lookups, and writes the spoken reply. If it cannot run, Basil says so. Automatic is a model on this Mac.',
    providerWarning: (model) => `What you ask, your profile, your recent tasks and anything Basil looks up for you are sent to ${model}, the same as when an agent task uses it.`,
  },
}

export function unavailableModelLabel(modelId: string): string {
  return `${modelId} (not available)`
}

export const UNAVAILABLE_MODEL_NOTE = 'This model is not available right now, so Basil is using Automatic for this part instead.'

export const SPOKEN_APPROVALS_NEEDS_VOICEPRINT = 'Set up your voiceprint first. Basil only accepts "approve" from a voice it recognizes as yours.'
export const SPOKEN_APPROVALS_EXPLANATION =
  'When an agent wants to run an ordinary command, Basil reads it back and listens for "approve" or "deny". Approving needs your voiceprint to match and works once, never as a standing permission. Riskier or longer requests stay on the approval card, and the card always shows what is waiting.'
export const APPROVAL_BY_VOICE_HINT = 'Say "approve" or "deny", or decide on the approval card.'
export const APPROVAL_ON_SCREEN_HINT = 'Decide this on the approval card.'

export const EMPTY_FEED_WAKE_WORD = 'Say "Hey Basil" and ask for something.'
export const EMPTY_FEED_AMBIENT = 'Just talk. Basil answers when you speak to it, and ignores everything else.'
export const EMPTY_FEED_OFF = 'Voice Mode is off. Press Start to begin.'
export const OPEN_TASK_LABEL = 'Open task'
export const HEARING_PLACEHOLDER = '…'
export const OVERHEARD_LABEL = 'Heard, not acted on'
export const OVERHEARD_FALLBACK_NOTE = 'Heard, but not acted on'
export const THINKING_LABEL = 'Thinking…'
/** The time a turn was said, in the person's chosen time format, as the Conversation window shows the time of its messages. `at` is seconds since the epoch. */
export function formatTurnTime(at: number, preferences: DateDisplayPreferences = getDateDisplayPreferences()): string {
  return formatTimeOfDayForDisplay(at * 1000, preferences)
}

/** What the empty feed says: how to begin when Voice Mode is running, and how to start it when it is not. */
export function emptyFeedText(host: HostState, status: VoiceModeStatus | null): string {
  if (!isRunning(host)) return EMPTY_FEED_OFF
  return isAmbient(status) ? EMPTY_FEED_AMBIENT : EMPTY_FEED_WAKE_WORD
}
