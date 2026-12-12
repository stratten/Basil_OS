/*
 * Setup assistant store reducer (core)
 *
 * Owns only two things:
 *   - `initialState`: the store seed.
 *   - `reducer()`: the main action switch that maps every
 *     `SetupAssistantAction.type` onto a state transition.
 *
 * If a helper isn't in this file, it lives in `./helpers/`:
 *   - helpers/setupAgentEventReducer.ts      (inner switch for `apply_event` -> SSE events)
 *   - helpers/messageBubbleHelpers.ts        (addInline* / addUserAcknowledgment placement)
 *   - helpers/proposalAndArtifactHelpers.ts  (artifact, proposal/receipt, wrap-up slice mutators)
 *   - helpers/agendaHelpers.ts               (sessionAgenda + pendingAgendaConfirmations transitions)
 *   - helpers/ssePayloadNormalizers.ts       (snake_case -> camelCase trust-boundary translators)
 *
 * `index.ts` is unchanged and only ever sees `initialState` and
 * `reducer` from this file, so consumers outside this folder
 * (BasilConversation.tsx, SetupAssistantApp.tsx, the hooks, etc.) are
 * unaffected by anything in `./helpers/`.
 */

import type {
  SetupAssistantAction,
  SetupAssistantState,
} from './types'

import {
  addAgendaConfirmationRequest,
  applyAgendaMarks,
  resolveAgendaConfirmation,
  setSessionAgenda,
} from './helpers/agendaHelpers'
import {
  addInlineDillDraft,
  addUserAcknowledgment,
} from './helpers/messageBubbleHelpers'
import {
  applyWrapUpProposed,
  updateProposalState,
} from './helpers/proposalAndArtifactHelpers'
import { applySetupAgentEvent } from './helpers/setupAgentEventReducer'


export const initialState: SetupAssistantState = {
  setupStage: 'welcome',
  setupAgentModelAccess: null,
  expressComfort: null,
  observations: [],
  messages: [],
  artifacts: [],
  pendingProposals: {},
  currentChips: [],
  currentChipsMultiSelect: false,
  interactionStyle: [],
  guidedProfile: null,
  importedContext: null,
  isStreaming: false,
  discoveryFacts: [],
  wasSkipped: false,
  isFinalizingWrapUp: false,
  finalizeError: null,
  latestProgressNarration: null,
  lastStreamActivity: null,
  trackedAgentTasks: {},
  trackedAssistantSessions: {},
  sessionAgenda: [],
  pendingAgendaConfirmations: {},
  isAgendaSidebarCollapsed: false,
}

export function reducer(
  state: SetupAssistantState,
  action: SetupAssistantAction,
): SetupAssistantState {
  switch (action.type) {
    case 'set_stage':
      return { ...state, setupStage: action.setupStage }
    // Going back from orientation drops what the abandoned orientation run produced, so continuing again starts from a clean screen instead of showing every observation twice.
    case 'leave_orientation':
      return {
        ...state,
        setupStage: action.setupStage,
        messages: [],
        observations: [],
        isStreaming: false,
        lastStreamActivity: null,
        latestProgressNarration: null,
      }
    case 'set_interaction_style':
      return { ...state, interactionStyle: action.interactionStyle }
    case 'set_guided_profile':
      return { ...state, guidedProfile: action.guidedProfile }
    case 'restore_saved_session':
      return {
        ...state,
        setupAgentModelAccess: action.setupAgentModelAccess,
        sessionAgenda: action.sessionAgenda,
        interactionStyle: action.interactionStyle,
        setupStage: 'conversation',
      }
    case 'merge_imported_context': {
      const previous = state.importedContext
      const mergeTitles = (existing: string[] | undefined, incoming: string[]) => [...new Set([...(existing ?? []), ...incoming])].slice(0, 10)
      return {
        ...state,
        importedContext: {
          entries_added: (previous?.entries_added ?? 0) + action.summary.entries_added,
          facts_proposed: (previous?.facts_proposed ?? 0) + action.summary.facts_proposed,
          fact_titles: mergeTitles(previous?.fact_titles, action.summary.fact_titles),
          note_titles: mergeTitles(previous?.note_titles, action.summary.note_titles),
          ...(previous?.profile_updated || action.summary.profile_updated
            ? { profile_updated: true, profile_summary: action.summary.profile_summary ?? previous?.profile_summary ?? '' }
            : {}),
        },
      }
    }
    case 'clear_imported_profile': {
      const previous = state.importedContext
      if (!previous) return state
      const remaining = {
        entries_added: previous.entries_added,
        facts_proposed: previous.facts_proposed,
        fact_titles: previous.fact_titles,
        note_titles: previous.note_titles,
      }
      return { ...state, importedContext: remaining.entries_added > 0 || remaining.facts_proposed > 0 ? remaining : null }
    }
    case 'set_model_access':
      return { ...state, setupAgentModelAccess: action.setupAgentModelAccess }
    case 'set_express_comfort':
      return { ...state, expressComfort: action.expressComfort }
    case 'append_user_message':
      return {
        ...state,
        currentChips: [],
        currentChipsMultiSelect: false,
        messages: [
          ...state.messages,
          {
            id: `user-${Date.now()}`,
            role: 'user',
            content: action.content,
            createdAt: new Date().toISOString(),
            inlineReceipts: [],
          },
        ],
      }
    case 'apply_event':
      return applySetupAgentEvent(state, action.event)
    case 'set_error':
      return { ...state, errorMessage: action.errorMessage, isStreaming: false, lastStreamActivity: null }
    case 'set_proposal_state':
      return updateProposalState(
        state,
        action.proposalId,
        action.approvalState,
        action.statusMessage,
        action.errorMessage,
        action.appearanceChange,
      )
    case 'set_discovery_facts':
      return { ...state, discoveryFacts: action.discoveryFacts }
    case 'mark_setup_skipped':
      return { ...state, wasSkipped: true, setupStage: 'wrap_up', isStreaming: false, lastStreamActivity: null }
    case 'set_is_finalizing_wrap_up':
      return { ...state, isFinalizingWrapUp: action.isFinalizingWrapUp }
    case 'set_finalize_error':
      return { ...state, finalizeError: action.finalizeError }
    case 'set_wrap_up_proposal':
      return applyWrapUpProposed(state, action.proposal)
    case 'register_tracked_agent_task':
      if (state.trackedAgentTasks[action.agentTaskId]) {
        return state
      }
      return {
        ...state,
        trackedAgentTasks: {
          ...state.trackedAgentTasks,
          [action.agentTaskId]: {
            agentTaskId: action.agentTaskId,
            registeredAt: Date.now(),
            lastStatus: null,
            lastResultMessage: null,
            lastObservationAt: 0,
            isTerminal: false,
          },
        },
      }
    case 'observe_tracked_agent_task': {
      const existing = state.trackedAgentTasks[action.agentTaskId]
      if (!existing) return state
      return {
        ...state,
        trackedAgentTasks: {
          ...state.trackedAgentTasks,
          [action.agentTaskId]: {
            ...existing,
            lastStatus: action.status,
            lastResultMessage: action.resultMessage,
            lastObservationAt: action.observedAt,
            isTerminal: action.isTerminal || existing.isTerminal,
          },
        },
      }
    }
    case 'clear_tracked_agent_task': {
      if (!state.trackedAgentTasks[action.agentTaskId]) return state
      const next = { ...state.trackedAgentTasks }
      delete next[action.agentTaskId]
      return { ...state, trackedAgentTasks: next }
    }
    case 'register_tracked_assistant_session':
      if (state.trackedAssistantSessions[action.assistantSessionId]) {
        return state
      }
      return {
        ...state,
        trackedAssistantSessions: {
          ...state.trackedAssistantSessions,
          [action.assistantSessionId]: {
            assistantSessionId: action.assistantSessionId,
            registeredAt: Date.now(),
            lastStatus: null,
            lastResultText: null,
            lastObservationAt: 0,
            isTerminal: false,
          },
        },
      }
    case 'observe_tracked_assistant_session': {
      const existing = state.trackedAssistantSessions[action.assistantSessionId]
      // Same permissive policy as observe_tracked_agent_task: if the
      // registration hasn't landed yet (the Dill draft can complete fast
      // enough to beat the bridge action-result round-trip), silently
      // no-op for the tracking slice. The caller still fires the
      // re-engagement turn regardless, so the agent reaction path is
      // unaffected; only the inflight-UI state is missing.
      if (!existing) return state
      return {
        ...state,
        trackedAssistantSessions: {
          ...state.trackedAssistantSessions,
          [action.assistantSessionId]: {
            ...existing,
            lastStatus: action.status,
            lastResultText: action.resultText,
            lastObservationAt: action.observedAt,
            isTerminal: action.isTerminal || existing.isTerminal,
          },
        },
      }
    }
    case 'clear_tracked_assistant_session': {
      if (!state.trackedAssistantSessions[action.assistantSessionId]) return state
      const next = { ...state.trackedAssistantSessions }
      delete next[action.assistantSessionId]
      return { ...state, trackedAssistantSessions: next }
    }
    case 'add_inline_dill_draft':
      return addInlineDillDraft(state, action.draft)
    case 'add_user_acknowledgment':
      return addUserAcknowledgment(state, action.acknowledgment)
    case 'set_session_agenda':
      return setSessionAgenda(state, action.items)
    case 'apply_agenda_marks':
      return applyAgendaMarks(state, action.marks)
    case 'add_agenda_confirmation_request':
      return addAgendaConfirmationRequest(state, action.confirmation)
    case 'resolve_agenda_confirmation':
      return resolveAgendaConfirmation(
        state,
        action.confirmationId,
        action.resolution,
        action.resolvedAt,
      )
    case 'set_agenda_sidebar_collapsed':
      return { ...state, isAgendaSidebarCollapsed: action.collapsed }
    default:
      return state
  }
}
