import { postToSwiftHandler } from '@shared/swiftBridge'
import type {
  AgentTaskIndependenceLevel,
  AgentTaskInputModality,
  AssistantOutputPasteMode,
  AssistantSessionInputMode,
  ReasoningDefaultsNativeEvent,
} from '../../types'

type OutgoingReasoningDefaultsMessage =
  | { type: 'reactReady'; protocolVersion: 1 }
  | { type: 'requestUpdateSelectedModel'; requestId: string; modelId: string }
  | { type: 'requestUpdateCloseAssistantSessionOnInsert'; requestId: string; enabled: boolean }
  | { type: 'requestUpdateAssistantOutputPasteMode'; requestId: string; mode: AssistantOutputPasteMode }
  | { type: 'requestUpdateUseRegionSelection'; requestId: string; enabled: boolean }
  | { type: 'requestUpdateModelUnloadDelay'; requestId: string; seconds: number }
  | { type: 'requestUpdateKeepModelLoadedWhileWindowOpen'; requestId: string; enabled: boolean }
  | { type: 'requestUpdateAgentTaskDefaultModality'; requestId: string; modality: AgentTaskInputModality }
  | { type: 'requestUpdateAgentTaskAutoReopenOnCompletion'; requestId: string; enabled: boolean }
  | { type: 'requestUpdateAgentTaskIndependenceDefault'; requestId: string; level: AgentTaskIndependenceLevel }
  | { type: 'requestUpdateAgentTaskStopBackgroundJobsOnQuit'; requestId: string; enabled: boolean }
  | { type: 'requestUpdateAgentTaskChainExpansion'; requestId: string; value: 'single' | 'multiple' }
  | { type: 'requestUpdateAgentTaskPushToTalk'; requestId: string; enabled: boolean }
  | { type: 'requestUpdateAgentTaskPushToTalkThreshold'; requestId: string; thresholdMs: number }
  | { type: 'requestUpdateAssistantSessionDefaultModality'; requestId: string; modality: AssistantSessionInputMode }
  | { type: 'requestUpdateAssistantSessionPushToTalk'; requestId: string; enabled: boolean }
  | { type: 'requestUpdateAssistantSessionPushToTalkThreshold'; requestId: string; thresholdMs: number }
  | { type: 'requestUpdateConversationDefaultConversationOnly'; requestId: string; enabled: boolean }

declare global {
  interface Window {
    basilReasoningDefaultsSettings?: {
      onEvent: (event: ReasoningDefaultsNativeEvent) => void
    }
  }
}

type EventHandler = (event: ReasoningDefaultsNativeEvent) => void

let queuedEvents: ReasoningDefaultsNativeEvent[] = []
let liveHandler: EventHandler | null = null

function dispatch(event: ReasoningDefaultsNativeEvent) {
  if (liveHandler) {
    liveHandler(event)
    return
  }
  queuedEvents.push(event)
}

window.basilReasoningDefaultsSettings = { onEvent: dispatch }

export function onReasoningDefaultsEvent(handler: EventHandler): () => void {
  liveHandler = handler
  const events = queuedEvents
  queuedEvents = []
  events.forEach(handler)
  return () => {
    if (liveHandler === handler) liveHandler = null
  }
}

function postMessage(message: OutgoingReasoningDefaultsMessage) {
  postToSwiftHandler('basilReasoningDefaultsSettingsBridge', message)
}

function requestId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function notifyReasoningDefaultsSettingsReady() {
  postMessage({ type: 'reactReady', protocolVersion: 1 })
}

export function requestUpdateSelectedModel(modelId: string): string {
  const id = requestId('updateSelectedModel')
  postMessage({ type: 'requestUpdateSelectedModel', requestId: id, modelId })
  return id
}

export function requestUpdateCloseAssistantSessionOnInsert(enabled: boolean): string {
  const id = requestId('updateCloseAssistantSessionOnInsert')
  postMessage({ type: 'requestUpdateCloseAssistantSessionOnInsert', requestId: id, enabled })
  return id
}

export function requestUpdateAssistantOutputPasteMode(mode: AssistantOutputPasteMode): string {
  const id = requestId('updateAssistantOutputPasteMode')
  postMessage({ type: 'requestUpdateAssistantOutputPasteMode', requestId: id, mode })
  return id
}

export function requestUpdateUseRegionSelection(enabled: boolean): string {
  const id = requestId('updateUseRegionSelection')
  postMessage({ type: 'requestUpdateUseRegionSelection', requestId: id, enabled })
  return id
}

export function requestUpdateModelUnloadDelay(seconds: number): string {
  const id = requestId('updateModelUnloadDelay')
  postMessage({ type: 'requestUpdateModelUnloadDelay', requestId: id, seconds })
  return id
}

export function requestUpdateKeepModelLoadedWhileWindowOpen(enabled: boolean): string {
  const id = requestId('updateKeepModelLoadedWhileWindowOpen')
  postMessage({ type: 'requestUpdateKeepModelLoadedWhileWindowOpen', requestId: id, enabled })
  return id
}

export function requestUpdateAgentTaskDefaultModality(modality: AgentTaskInputModality): string {
  const id = requestId('updateAgentTaskDefaultModality')
  postMessage({ type: 'requestUpdateAgentTaskDefaultModality', requestId: id, modality })
  return id
}

export function requestUpdateAgentTaskIndependenceDefault(level: AgentTaskIndependenceLevel): string {
  const id = requestId('updateAgentTaskIndependenceDefault')
  postMessage({ type: 'requestUpdateAgentTaskIndependenceDefault', requestId: id, level })
  return id
}

export function requestUpdateAgentTaskAutoReopenOnCompletion(enabled: boolean): string {
  const id = requestId('updateAgentTaskAutoReopenOnCompletion')
  postMessage({ type: 'requestUpdateAgentTaskAutoReopenOnCompletion', requestId: id, enabled })
  return id
}

export function requestUpdateAgentTaskStopBackgroundJobsOnQuit(enabled: boolean): string {
  const id = requestId('updateAgentTaskStopBackgroundJobsOnQuit')
  postMessage({ type: 'requestUpdateAgentTaskStopBackgroundJobsOnQuit', requestId: id, enabled })
  return id
}

export function requestUpdateAgentTaskChainExpansion(value: 'single' | 'multiple'): string {
  const id = requestId('updateAgentTaskChainExpansion')
  postMessage({ type: 'requestUpdateAgentTaskChainExpansion', requestId: id, value })
  return id
}

export function requestUpdateAgentTaskPushToTalk(enabled: boolean): string {
  const id = requestId('updateAgentTaskPushToTalk')
  postMessage({ type: 'requestUpdateAgentTaskPushToTalk', requestId: id, enabled })
  return id
}

export function requestUpdateAgentTaskPushToTalkThreshold(thresholdMs: number): string {
  const id = requestId('updateAgentTaskPushToTalkThreshold')
  postMessage({ type: 'requestUpdateAgentTaskPushToTalkThreshold', requestId: id, thresholdMs })
  return id
}

export function requestUpdateAssistantSessionDefaultModality(modality: AssistantSessionInputMode): string {
  const id = requestId('updateAssistantSessionDefaultModality')
  postMessage({ type: 'requestUpdateAssistantSessionDefaultModality', requestId: id, modality })
  return id
}

export function requestUpdateAssistantSessionPushToTalk(enabled: boolean): string {
  const id = requestId('updateAssistantSessionPushToTalk')
  postMessage({ type: 'requestUpdateAssistantSessionPushToTalk', requestId: id, enabled })
  return id
}

export function requestUpdateAssistantSessionPushToTalkThreshold(thresholdMs: number): string {
  const id = requestId('updateAssistantSessionPushToTalkThreshold')
  postMessage({ type: 'requestUpdateAssistantSessionPushToTalkThreshold', requestId: id, thresholdMs })
  return id
}

export function requestUpdateConversationDefaultConversationOnly(enabled: boolean): string {
  const id = requestId('updateConversationDefaultConversationOnly')
  postMessage({ type: 'requestUpdateConversationDefaultConversationOnly', requestId: id, enabled })
  return id
}
