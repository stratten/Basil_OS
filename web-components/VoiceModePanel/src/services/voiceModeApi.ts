import type { LiveSession, PackStatus, ReasoningModelOption, SettingsUpdate, ShadowRecord, VoiceModeStatus, VoiceSettings } from '../types'

const UNREACHABLE_MESSAGE = "Basil's background service is not available yet. Try again in a moment."
const CONFLICT_MESSAGE = 'Voice Mode is running or the request conflicts with its current state. Stop Voice Mode, then try again.'
const BASE_PATH = '/voice-mode'
/** The one list of reasoning models every model picker in the app reads, so this pane offers exactly what Settings and the Conversation offer. */
const REASONING_MODELS_PATH = '/settings/api_models/reasoning'

export interface VoiceModeApi {
  getStatus(): Promise<VoiceModeStatus>
  getLive(): Promise<LiveSession>
  /** Opens one of the tasks the feed shows in the Mac app, the same way asking Basil to show it does. */
  openTask(taskId: string): Promise<void>
  getReasoningModels(): Promise<ReasoningModelOption[]>
  updateSettings(update: SettingsUpdate): Promise<VoiceSettings>
  installPack(): Promise<PackStatus>
  removePack(): Promise<PackStatus>
  deleteVoiceprint(): Promise<void>
  readShadowLog(limit: number): Promise<ShadowRecord[]>
  deleteShadowLog(): Promise<void>
  previewVoice(voice: string, text: string): Promise<Blob>
}

/** The plain-language message for a failed request: the backend's own message when it sends one, otherwise a description of the status. */
export function describeFailure(status: number, body: unknown): string {
  const detail = (body as { detail?: unknown } | null)?.detail
  if (typeof detail === 'string' && detail.trim()) return detail
  const message = (detail as { message?: unknown } | null)?.message
  if (typeof message === 'string' && message.trim()) return message
  if (status === 409) return CONFLICT_MESSAGE
  return `Basil's background service returned an error (${status}) for Voice Mode.`
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function jsonInit(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

/** The one HTTP client for Voice Mode's status, settings, download, voiceprint, listening log, and voice preview routes. */
export function createVoiceModeApi(apiBase: string): VoiceModeApi {
  const base = apiBase.replace(/\/$/, '')

  async function send(path: string, init?: RequestInit, prefix: string = BASE_PATH): Promise<Response> {
    let response: Response
    try {
      response = await fetch(`${base}${prefix}${path}`, init)
    } catch {
      throw new Error(UNREACHABLE_MESSAGE)
    }
    if (!response.ok) throw new Error(describeFailure(response.status, await readBody(response)))
    return response
  }

  async function json<T>(path: string, init?: RequestInit, prefix: string = BASE_PATH): Promise<T> {
    const body = await readBody(await send(path, init, prefix))
    if (body === null) throw new Error("Basil could not read Voice Mode's response. Please try again.")
    return body as T
  }

  return {
    getStatus: () => json<VoiceModeStatus>('/status'),
    getLive: () => json<LiveSession>('/live'),
    openTask: async (taskId) => {
      await send('/open-task', jsonInit('POST', { task_id: taskId }))
    },
    getReasoningModels: async () => (await json<{ models: ReasoningModelOption[] }>(REASONING_MODELS_PATH, undefined, '')).models,
    updateSettings: (update) => json<VoiceSettings>('/settings', jsonInit('PUT', update)),
    installPack: () => json<PackStatus>('/pack/install', { method: 'POST' }),
    removePack: () => json<PackStatus>('/pack', { method: 'DELETE' }),
    deleteVoiceprint: async () => {
      await send('/enrollment', { method: 'DELETE' })
    },
    readShadowLog: async (limit) => (await json<{ records: ShadowRecord[] }>(`/shadow-log?limit=${limit}`)).records,
    deleteShadowLog: async () => {
      await send('/shadow-log', { method: 'DELETE' })
    },
    previewVoice: async (voice, text) => (await send('/preview', jsonInit('POST', { voice, text }))).blob(),
  }
}
