import { useEffect, useState } from 'react'
import { Switch } from '@shared/inputs/Switch'
import { BASIL_TEAM } from '@shared/teamIdentity'
import TokenizedSelect from '@shared/inputs/TokenizedSelect'
import { PolicyRadioGroup, type PolicyRadioOption } from '../components/PolicyRadioGroup'
import { useOptimisticSettings } from './useOptimisticSettings'
import {
  notifyReasoningDefaultsSettingsReady,
  onReasoningDefaultsEvent,
  requestUpdateAgentTaskAutoReopenOnCompletion,
  requestUpdateAgentTaskStopBackgroundJobsOnQuit,
  requestUpdateAgentTaskChainExpansion,
  requestUpdateAgentTaskDefaultModality,
  requestUpdateAgentTaskIndependenceDefault,
  requestUpdateAgentTaskPushToTalk,
  requestUpdateAgentTaskPushToTalkThreshold,
  requestUpdateAssistantSessionDefaultModality,
  requestUpdateAssistantSessionPushToTalk,
  requestUpdateAssistantSessionPushToTalkThreshold,
  requestUpdateAssistantOutputPasteMode,
  requestUpdateCloseAssistantSessionOnInsert,
  requestUpdateConversationDefaultConversationOnly,
  requestUpdateKeepModelLoadedWhileWindowOpen,
  requestUpdateModelUnloadDelay,
  requestUpdateSelectedModel,
  requestUpdateUseRegionSelection,
} from '../services/models/reasoningDefaultsBridge'
import type {
  AgentTaskIndependenceLevel,
  AgentTaskInputModality,
  AssistantOutputPasteMode,
  AssistantSessionInputMode,
  ReasoningDefaultsSettingsSnapshot,
} from '../types'

const DEBUG_LOG_PREFIX = '[ReasoningDefaultsSettings]'

function debugLog(step: string, detail?: unknown): void {
  const timestamp = new Date().toISOString().slice(11, 23)
  if (detail !== undefined) {
    console.log(`${DEBUG_LOG_PREFIX} ${timestamp} ${step}`, detail)
  } else {
    console.log(`${DEBUG_LOG_PREFIX} ${timestamp} ${step}`)
  }
}

const AGENT_TASK_INDEPENDENCE_OPTIONS: readonly { value: AgentTaskIndependenceLevel; label: string; title: string }[] = [
  { value: 'careful', label: 'Careful', title: 'Finish what was asked, then recommend the next step instead of taking it.' },
  { value: 'balanced', label: 'Balanced', title: 'No extra guidance: the agent decides case by case.' },
  { value: 'independent', label: 'Independent', title: 'Take the obvious next step toward your goal without asking, including follow-ups and production steps you asked for.' },
]

const AGENT_TASK_MODALITY_OPTIONS: readonly PolicyRadioOption<AgentTaskInputModality>[] = [
  { id: 'voice', label: 'Voice' },
  { id: 'text', label: 'Text' },
]

const ASSISTANT_SESSION_MODALITY_OPTIONS: readonly PolicyRadioOption<AssistantSessionInputMode>[] = [
  { id: 'speak', label: 'Speak' },
  { id: 'type', label: 'Type' },
]

const ASSISTANT_OUTPUT_PASTE_MODE_OPTIONS: readonly PolicyRadioOption<AssistantOutputPasteMode>[] = [
  { id: 'always', label: 'Always', description: 'Paste every finished response into the app you started from.' },
  { id: 'auto', label: 'Let Basil decide', description: 'Paste drafts, replies, and rewrites; keep explanations, answers, and research in the widget. If the model does not say, the response stays in the widget.' },
  { id: 'never', label: 'Never', description: 'Keep every response in the widget; copy it from there.' },
]

const DEFAULT_MODEL_UNLOAD_DELAY_SECONDS = 300

const MODEL_UNLOAD_DELAY_OPTIONS: readonly { seconds: number; label: string }[] = [
  { seconds: 0, label: 'Immediately' },
  { seconds: 30, label: '30 seconds' },
  { seconds: 60, label: '1 minute' },
  { seconds: 300, label: '5 minutes' },
  { seconds: 1800, label: '30 minutes' },
  { seconds: 3600, label: '1 hour' },
  { seconds: 7200, label: '2 hours' },
]

function describeModelUnloadDelay(seconds: number): string {
  if (seconds < 60) return `${seconds} seconds`
  if (seconds < 3600) return `${Math.round(seconds / 60)} minutes`
  return `${Math.round(seconds / 3600)} hours`
}

function modelUnloadDelayOptions(currentSeconds: number) {
  const options = MODEL_UNLOAD_DELAY_OPTIONS.map((option) => ({ value: option.seconds, label: option.label }))
  // A value set some other way must still show as the current choice.
  if (!options.some((option) => option.value === currentSeconds)) {
    options.push({ value: currentSeconds, label: describeModelUnloadDelay(currentSeconds) })
    options.sort((a, b) => a.value - b.value)
  }
  return options
}

function clampThreshold(value: number): number {
  return Math.min(5000, Math.max(500, value))
}

function PushToTalkThreshold({
  idPrefix,
  valueMs,
  disabled,
  onCommit,
}: {
  idPrefix: string
  valueMs: number
  disabled?: boolean
  onCommit: (thresholdMs: number) => void
}) {
  const [draftValue, setDraftValue] = useState(String(valueMs))

  useEffect(() => {
    setDraftValue(String(valueMs))
  }, [valueMs])

  function commitDraft() {
    const nextValue = clampThreshold(Number(draftValue) || 500)
    setDraftValue(String(nextValue))
    if (nextValue !== valueMs) onCommit(nextValue)
  }

  return (
    <div className="reasoning-defaults-threshold">
      <div className="reasoning-defaults-threshold-row">
        <label htmlFor={`${idPrefix}-threshold-input`}>Threshold duration:</label>
        <input
          id={`${idPrefix}-threshold-input`}
          type="number"
          min={500}
          max={5000}
          value={draftValue}
          disabled={disabled}
          onChange={(event) => setDraftValue(event.target.value)}
          onBlur={commitDraft}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
        <span>ms</span>
      </div>
      <p className="reasoning-defaults-field-hint">Current: {(valueMs / 1000).toFixed(2)} seconds</p>
      <input
        type="range"
        min={500}
        max={5000}
        step={50}
        value={draftValue}
        disabled={disabled}
        aria-label={`${idPrefix} push-to-talk threshold`}
        onChange={(event) => setDraftValue(event.target.value)}
        onBlur={commitDraft}
        onKeyUp={commitDraft}
        onPointerUp={commitDraft}
      />
      <p className="reasoning-defaults-field-hint">Range: 0.5 - 5.0 seconds</p>
    </div>
  )
}

export function ReasoningDefaultsSettingsApp() {
  const { settings, isSaving, setSettings, track, receiveSnapshot, resolveIntent } = useOptimisticSettings<ReasoningDefaultsSettingsSnapshot>()
  const [loadError, setLoadError] = useState<string | null>(null)
  const [requestError, setRequestError] = useState<string | null>(null)

  useEffect(() => {
    debugLog('mount: subscribing to native events')
    const unsubscribe = onReasoningDefaultsEvent((event) => {
      debugLog(`event received: ${event.type}`, event)
      if (event.type === 'init' || event.type === 'snapshot') {
        debugLog(`applying ${event.type} -> agentTaskDefaultModality=${event.settings?.agentTaskDefaultModality}, assistantSessionDefaultModality=${event.settings?.assistantSessionDefaultModality}`)
        receiveSnapshot(event.settings)
        setLoadError(null)
        return
      }
      if (event.type === 'loadError') {
        debugLog('load error', event.message)
        setLoadError(event.message)
        return
      }
      if (event.type === 'intentResult') {
        const outcome = resolveIntent(event.requestId, event.status)
        debugLog(`intentResult requestId=${event.requestId} status=${event.status} outcome=${outcome}`)
        if (outcome === 'error') setRequestError(event.message ?? 'Failed to update the setting.')
      }
    })
    debugLog('mount: notifying native side ready')
    notifyReasoningDefaultsSettingsReady()
    return () => {
      debugLog('unmount: unsubscribing from native events')
      unsubscribe()
    }
  }, [])

  function submit(id: string) {
    debugLog(`submit: request ${id} now pending`)
    setRequestError(null)
    track(id)
  }

  if (!settings && !loadError) {
    return <p className="reasoning-defaults-status" role="status">Loading Automation & Agents settings...</p>
  }

  if (loadError) {
    return (
      <div className="reasoning-defaults-error">
        <p role="alert">{loadError}</p>
        <button type="button" className="secondary-button" onClick={() => notifyReasoningDefaultsSettingsReady()}>Retry</button>
      </div>
    )
  }

  const s = settings!
  const hasNoModels =
    s.localModels.length === 0 &&
    (s.apiModels.length === 0 || !s.useApiModels) &&
    (s.customModels.length === 0 || !s.useApiModels)

  return (
    <div className="reasoning-defaults-shell">
      <section className="reasoning-defaults-section" aria-labelledby="reasoning-defaults-model-heading">
        <h2 id="reasoning-defaults-model-heading">Default Model</h2>
        <div className="reasoning-defaults-field-row">
          <div className="reasoning-defaults-field">
            <span className="reasoning-defaults-field-label" aria-hidden="true">Model</span>
            <TokenizedSelect
              value={s.selectedModelId}
              disabled={hasNoModels}
              ariaLabel="Default reasoning model"
              onValueChange={(next) => {
                setSettings({ ...s, selectedModelId: next })
                submit(requestUpdateSelectedModel(next))
              }}
              options={[
                ...s.localModels.map((model) => ({ value: model.id, label: model.displayName, group: 'Local Models' })),
                ...(s.useApiModels ? s.apiModels.map((model) => ({ value: model.id, label: model.displayName, group: 'API Models' })) : []),
                ...(s.useApiModels ? s.customModels.map((model) => ({ value: model.id, label: model.displayName, group: 'Custom Models' })) : []),
              ]}
            />
            {hasNoModels && <p className="reasoning-defaults-field-hint">No reasoning models available</p>}
          </div>
          <div className="reasoning-defaults-field">
            <span className="reasoning-defaults-field-label" aria-hidden="true">Unload local model after</span>
            <TokenizedSelect
              value={s.modelUnloadDelaySeconds ?? DEFAULT_MODEL_UNLOAD_DELAY_SECONDS}
              ariaLabel="Unload local model after"
              onValueChange={(seconds) => { setSettings({ ...s, modelUnloadDelaySeconds: seconds }); submit(requestUpdateModelUnloadDelay(seconds)) }}
              options={modelUnloadDelayOptions(s.modelUnloadDelaySeconds ?? DEFAULT_MODEL_UNLOAD_DELAY_SECONDS)}
            />
            <p className="reasoning-defaults-field-hint">How long a local model stays in memory after it was last used. A task that is running always keeps its model loaded. The next request after it unloads takes a few seconds longer while the model loads again.</p>
            <Switch
              id="reasoning-defaults-keep-loaded-window-open"
              label="Keep loaded while a task window is open"
              checked={s.keepModelLoadedWhileWindowOpen !== false}
              onChange={(checked) => { setSettings({ ...s, keepModelLoadedWhileWindowOpen: checked }); submit(requestUpdateKeepModelLoadedWhileWindowOpen(checked)) }}
            />
            <p className="reasoning-defaults-field-hint">While any task window is open, including finished tasks you could continue, the local model stays loaded even past the delay above. Turn this off to unload on the delay regardless of open windows.</p>
          </div>
        </div>
      </section>

      <section className="reasoning-defaults-section" aria-labelledby="reasoning-defaults-agent-task-heading">
        <h2 id="reasoning-defaults-agent-task-heading">{BASIL_TEAM.agentTask.pairedName}</h2>
        <PolicyRadioGroup
          legend="Default input mode"
          name="agent-task-default-modality"
          options={AGENT_TASK_MODALITY_OPTIONS}
          value={s.agentTaskDefaultModality}
          onChange={(next) => {
            debugLog(`AgentTask radio clicked: ${s.agentTaskDefaultModality} -> ${next} (optimistic setSettings)`)
            setSettings({ ...s, agentTaskDefaultModality: next })
            const requestId = requestUpdateAgentTaskDefaultModality(next)
            debugLog(`AgentTask update sent to native, requestId=${requestId}`)
            submit(requestId)
          }}
        />
        <p className="reasoning-defaults-field-hint">Chooses whether new Paprika tasks open the mic immediately or begin in the text editor. Affects the initial capture widget and the new-task overlay; voice follow-ups are unaffected.</p>
        <div className="reasoning-defaults-field">
          <span className="reasoning-defaults-field-label" aria-hidden="true">Independence</span>
          <TokenizedSelect<AgentTaskIndependenceLevel>
            value={s.agentTaskIndependenceDefault ?? 'balanced'}
            ariaLabel="Default independence for new Paprika tasks"
            options={AGENT_TASK_INDEPENDENCE_OPTIONS}
            onValueChange={(next) => { setSettings({ ...s, agentTaskIndependenceDefault: next }); submit(requestUpdateAgentTaskIndependenceDefault(next)) }}
          />
        </div>
        <p className="reasoning-defaults-field-hint">How much a Paprika task does on its own when it has no level of its own. It guides the agent and does not change what it is allowed to do: auto-approve, allowed commands, and connection settings still decide that. Each task can change its level in its own window, and a change here applies only to tasks that have not chosen one.</p>
        <Switch
          id="reasoning-defaults-agent-task-auto-reopen"
          label="Automatically reopen collapsed Paprika tasks when they finish"
          checked={s.agentTaskAutoReopenOnCompletion}
          onChange={(checked) => { setSettings({ ...s, agentTaskAutoReopenOnCompletion: checked }); submit(requestUpdateAgentTaskAutoReopenOnCompletion(checked)) }}
        />
        <p className="reasoning-defaults-field-hint">When any Paprika task completes or fails while its result window is collapsed, reopen the window to show the final update. A task other than the one the window is showing is not switched to, so its unread entry is what you see. A task that needs your approval or input reopens the window whatever this setting is.</p>
        <Switch
          id="reasoning-defaults-agent-task-stop-jobs-on-quit"
          label="Always stop Paprika background jobs when Basil quits"
          checked={s.agentTaskStopBackgroundJobsOnQuit === true}
          onChange={(checked) => { setSettings({ ...s, agentTaskStopBackgroundJobsOnQuit: checked }); submit(requestUpdateAgentTaskStopBackgroundJobsOnQuit(checked)) }}
        />
        <p className="reasoning-defaults-field-hint">When this is off, quitting Basil while background jobs are running asks which of them to stop and which to keep running without Basil. A job you keep runs for up to 72 hours, finishes or stops on its own, and shows up again in its task when you reopen Basil. Turn this on to stop every job on quit without asking.</p>
        <Switch
          id="reasoning-defaults-agent-task-ptt"
          label="Enable push-to-talk mode"
          checked={s.agentTaskPushToTalk}
          onChange={(checked) => { setSettings({ ...s, agentTaskPushToTalk: checked }); submit(requestUpdateAgentTaskPushToTalk(checked)) }}
        />
        <p className="reasoning-defaults-field-hint">When enabled, holding the Paprika hotkey for longer than the threshold will automatically process when released.</p>
        {s.agentTaskPushToTalk && (
          <PushToTalkThreshold
            idPrefix="agent-task"
            valueMs={s.agentTaskPushToTalkThreshold}
            onCommit={(thresholdMs) => { setSettings({ ...s, agentTaskPushToTalkThreshold: thresholdMs }); submit(requestUpdateAgentTaskPushToTalkThreshold(thresholdMs)) }}
          />
        )}
        <Switch
          id="reasoning-defaults-agent-task-chain-expansion"
          label="Keep several turns open at once"
          checked={s.agentTaskChainExpansion === 'multiple'}
          onChange={(keepSeveralOpen) => {
            const value = keepSeveralOpen ? 'multiple' : 'single'
            setSettings({ ...s, agentTaskChainExpansion: value })
            submit(requestUpdateAgentTaskChainExpansion(value))
          }}
        />
        <p className="reasoning-defaults-field-hint">When a Paprika task has follow-ups, its two most recent earlier turns always start open, and older turns start collapsed. Opening an older turn normally closes the older one that was open. Turn this on to keep several older turns open so you can compare them, with an expand all and collapse all control above the turns. It applies to result windows opened afterward.</p>
      </section>

      <section className="reasoning-defaults-section" aria-labelledby="reasoning-defaults-assistant-session-heading">
        <h2 id="reasoning-defaults-assistant-session-heading">{BASIL_TEAM.assistantSession.pairedName}</h2>
        <div className="reasoning-defaults-columns">
          <div className="reasoning-defaults-column" role="group" aria-labelledby="reasoning-defaults-assistant-session-input-heading">
            <h3 id="reasoning-defaults-assistant-session-input-heading">Input</h3>
        <PolicyRadioGroup
          legend="Default input mode"
          name="assistant-session-default-modality"
          options={ASSISTANT_SESSION_MODALITY_OPTIONS}
          value={s.assistantSessionDefaultModality}
          onChange={(next) => {
            debugLog(`AssistantSession radio clicked: ${s.assistantSessionDefaultModality} -> ${next} (optimistic setSettings)`)
            setSettings({ ...s, assistantSessionDefaultModality: next })
            const requestId = requestUpdateAssistantSessionDefaultModality(next)
            debugLog(`AssistantSession update sent to native, requestId=${requestId}`)
            submit(requestId)
          }}
        />
        <p className="reasoning-defaults-field-hint">Chooses whether the suggestion widget opens with the mic recording or in the typed-instruction editor. The Speak/Type toggle in the widget's header still overrides this per-session.</p>
        <Switch
          id="reasoning-defaults-assistant-session-ptt"
          label="Enable push-to-talk mode"
          checked={s.assistantSessionPushToTalk}
          onChange={(checked) => { setSettings({ ...s, assistantSessionPushToTalk: checked }); submit(requestUpdateAssistantSessionPushToTalk(checked)) }}
        />
        <p className="reasoning-defaults-field-hint">When enabled, holding the Dill hotkey for longer than the threshold will automatically process when released.</p>
        {s.assistantSessionPushToTalk && (
          <PushToTalkThreshold
            idPrefix="assistant-session"
            valueMs={s.assistantSessionPushToTalkThreshold}
            onCommit={(thresholdMs) => { setSettings({ ...s, assistantSessionPushToTalkThreshold: thresholdMs }); submit(requestUpdateAssistantSessionPushToTalkThreshold(thresholdMs)) }}
          />
        )}
          </div>
          <div className="reasoning-defaults-column" role="group" aria-labelledby="reasoning-defaults-behavior-heading">
            <h3 id="reasoning-defaults-behavior-heading">Behavior</h3>
        <Switch
          id="reasoning-defaults-close-on-insert"
          label="Close Dill after inserting"
          checked={s.closeAssistantSessionOnInsert}
          onChange={(checked) => { setSettings({ ...s, closeAssistantSessionOnInsert: checked }); submit(requestUpdateCloseAssistantSessionOnInsert(checked)) }}
        />
        <PolicyRadioGroup
          legend="Paste output"
          name="assistant-output-paste-mode"
          options={ASSISTANT_OUTPUT_PASTE_MODE_OPTIONS}
          value={s.assistantOutputPasteMode}
          onChange={(next) => { setSettings({ ...s, assistantOutputPasteMode: next }); submit(requestUpdateAssistantOutputPasteMode(next)) }}
        />
        <p className="reasoning-defaults-field-hint">Output is only pasted into the app that was in front when you started the session. If you switch to another app before it finishes, the response stays in the widget.</p>
        <Switch
          id="reasoning-defaults-region-selection"
          label="Use region selection for capture"
          checked={s.useRegionSelection}
          onChange={(checked) => { setSettings({ ...s, useRegionSelection: checked }); submit(requestUpdateUseRegionSelection(checked)) }}
        />
        <p className="reasoning-defaults-field-hint">When enabled, allows manual screen region selection instead of automatic window capture for Enhanced and Dill.</p>
          </div>
        </div>
      </section>

      <section className="reasoning-defaults-section" aria-labelledby="reasoning-defaults-conversation-heading">
        <h2 id="reasoning-defaults-conversation-heading">Conversation</h2>
        <Switch
          id="reasoning-defaults-conversation-only-default"
          label="Start new conversations in Conversation only"
          checked={s.conversationDefaultConversationOnly === true}
          onChange={(checked) => { setSettings({ ...s, conversationDefaultConversationOnly: checked }); submit(requestUpdateConversationDefaultConversationOnly(checked)) }}
        />
        <p className="reasoning-defaults-field-hint">New conversations keep replies in the conversation instead of starting Paprika tasks. Each conversation remembers its own Conversation only choice, so changing this default does not change existing conversations.</p>
      </section>

      <p className="settings-visually-hidden" role="status">{isSaving ? 'Saving setting...' : ''}</p>
      {requestError && <p className="reasoning-defaults-inline-error" role="alert">{requestError}</p>}
    </div>
  )
}
