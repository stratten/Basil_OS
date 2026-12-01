import { useCallback, useEffect, useRef, useState } from 'react'
import { sendHostCommand } from '../services/bridge'
import type { VoiceModeApi } from '../services/voiceModeApi'
import type { VoiceEventSocket } from '../services/voiceWebSocket'
import { STATUS_CHANGED_EVENT } from './voiceFeedEvents'
import { type HostState, type ReasoningModelOption, type SettingsUpdate, type ShadowRecord, type VoiceModeStatus, type VoiceRouteOverride } from '../types'
import { PREVIEW_SENTENCE } from './voiceModeText'

export const SHADOW_LOG_LIMIT = 50

export interface VoiceModeController {
  status: VoiceModeStatus | null
  statusError: string | null
  busy: boolean
  actionMessage: string | null
  /** Null until Basil has listed the reasoning models a role can use. */
  reasoningModels: ReasoningModelOption[] | null
  /** Set when that list could not be read, so the pickers can say so instead of looking empty. */
  reasoningModelsError: string | null
  /** Null until the person asks to see the listening log. */
  shadowRecords: ShadowRecord[] | null
  refresh: () => Promise<void>
  start: () => void
  /** Stops listening, and also cancels a voiceprint setup that is in progress. */
  stop: () => void
  /** Releases the microphone without ending the session, so dictation and other apps can use it. */
  mute: () => void
  unmute: () => void
  startEnrollment: () => void
  setRouteOverride: (value: VoiceRouteOverride) => void
  installPack: () => void
  /** Opens a task the feed shows in the Mac app. A failure appears in `actionMessage`. */
  openTask: (taskId: string) => void
  removePack: () => void
  update: (change: SettingsUpdate) => void
  previewVoice: () => void
  deleteVoiceprint: () => void
  loadShadowLog: () => void
  deleteShadowLog: () => void
}

/** Everything Voice Mode shows that the backend owns, plus every action the window offers. The status is read once when the window opens, again whenever the backend says it changed or the connection comes back, and again after each action, and never on a timer. The microphone, speaker, and audio connection stay with the Mac app and are reached through `sendHostCommand`. */
export function useVoiceMode(api: VoiceModeApi | null, host: HostState, socket: Pick<VoiceEventSocket, 'subscribe' | 'onConnect'>): VoiceModeController {
  const [status, setStatus] = useState<VoiceModeStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionMessage, setActionMessage] = useState<string | null>(null)
  const [shadowRecords, setShadowRecords] = useState<ShadowRecord[] | null>(null)
  const [reasoningModels, setReasoningModels] = useState<ReasoningModelOption[] | null>(null)
  const [reasoningModelsError, setReasoningModelsError] = useState<string | null>(null)
  const busyRef = useRef(false)
  const previewRef = useRef<HTMLAudioElement | null>(null)
  const readInFlight = useRef<Promise<void> | null>(null)
  const readAgain = useRef(false)

  /** Reads the status. Asking while a read is under way makes it read once more afterward instead of starting a second request, so a burst of changes costs at most two reads. */
  const refresh = useCallback(async () => {
    if (!api) return
    if (readInFlight.current) {
      readAgain.current = true
      return readInFlight.current
    }
    const read = (async () => {
      do {
        readAgain.current = false
        try {
          const fresh = await api.getStatus()
          setStatus((current) => (JSON.stringify(current) === JSON.stringify(fresh) ? current : fresh))
          setStatusError(null)
        } catch (error) {
          setStatusError(error instanceof Error ? error.message : String(error))
        }
      } while (readAgain.current)
    })()
    readInFlight.current = read
    try {
      await read
    } finally {
      readInFlight.current = null
    }
  }, [api])

  useEffect(() => {
    if (!api) return undefined
    void refresh()
    const stopListening = socket.subscribe((event) => {
      if (event.event_type === STATUS_CHANGED_EVENT) void refresh()
    })
    const stopReconnecting = socket.onConnect(() => void refresh())
    return () => {
      stopListening()
      stopReconnecting()
    }
  }, [api, refresh, socket])

  useEffect(() => {
    void refresh()
  }, [host.phase, refresh])

  useEffect(() => {
    if (!api) return undefined
    let canceled = false
    api
      .getReasoningModels()
      .then((models) => {
        if (canceled) return
        setReasoningModels(models)
        setReasoningModelsError(null)
      })
      .catch((error: unknown) => {
        if (canceled) return
        setReasoningModels([])
        setReasoningModelsError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      canceled = true
    }
  }, [api])

  useEffect(() => () => previewRef.current?.pause(), [])

  const perform = useCallback(
    (work: () => Promise<void>) => {
      if (busyRef.current) return
      busyRef.current = true
      setBusy(true)
      setActionMessage(null)
      void work()
        .catch((error: unknown) => setActionMessage(error instanceof Error ? error.message : String(error)))
        .finally(() => {
          busyRef.current = false
          setBusy(false)
          void refresh()
        })
    },
    [refresh],
  )

  const withApi = useCallback(
    (work: (api: VoiceModeApi) => Promise<void>) => perform(() => (api ? work(api) : Promise.resolve())),
    [api, perform],
  )

  return {
    status,
    statusError,
    busy,
    actionMessage,
    reasoningModels,
    reasoningModelsError,
    shadowRecords,
    refresh,
    start: () => {
      setActionMessage(null)
      sendHostCommand({ type: 'start' })
    },
    stop: () => sendHostCommand({ type: 'stop' }),
    mute: () => sendHostCommand({ type: 'mute' }),
    unmute: () => sendHostCommand({ type: 'unmute' }),
    startEnrollment: () => sendHostCommand({ type: 'startEnrollment' }),
    setRouteOverride: (value) => sendHostCommand({ type: 'setRouteOverride', value }),
    openTask: (taskId) => withApi((client) => client.openTask(taskId)),
    installPack: () => withApi((client) => client.installPack().then(() => undefined)),
    removePack: () => withApi((client) => client.removePack().then(() => undefined)),
    update: (change) => withApi((client) => client.updateSettings(change).then(() => undefined)),
    deleteVoiceprint: () => withApi((client) => client.deleteVoiceprint()),
    loadShadowLog: () => withApi(async (client) => setShadowRecords(await client.readShadowLog(SHADOW_LOG_LIMIT))),
    deleteShadowLog: () =>
      withApi(async (client) => {
        await client.deleteShadowLog()
        setShadowRecords(null)
      }),
    previewVoice: () => {
      const voice = status?.settings.voice
      if (!voice) return
      withApi(async (client) => {
        const url = URL.createObjectURL(await client.previewVoice(voice, PREVIEW_SENTENCE))
        previewRef.current?.pause()
        const audio = new Audio(url)
        audio.addEventListener('ended', () => URL.revokeObjectURL(url), { once: true })
        previewRef.current = audio
        await audio.play()
      })
    },
  }
}
