import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { basilBoardWebSocket } from '../../../services/websocket';
import { submitPensieveAgentPrompt, type GraphViewResult, type GraphViewSpec } from '../pensieveApi';
import {
  appendDelegationProposal,
  appendNote,
  appendReplyDraft,
  clearOverrideTurn,
  completeTurnAnswered,
  completeTurnReshaped,
  createSteeringTranscript,
  failTurn,
  findDelegationProposal,
  findHandedOffTaskId,
  findLatestTurnId,
  findTurnIdForTask,
  markTurnHandedOff,
  recentTurnsForContext,
  setDelegationProposalStatus,
  setHandedOffTaskStatus,
  setReplyDraftStatus,
  setTurnProgress,
  startTurn,
  type HandedOffTaskStatus,
  type SteeringTranscriptState,
} from './pensieveSteeringTranscript';

export interface SteeredViewUpdate {
  spec: GraphViewSpec | null;
  result: GraphViewResult | null;
  layoutExplicitlySet: boolean;
  /** The assistant's one-sentence reason for the change, when it gave one. */
  summary: string | null;
}

export interface SteeringSubmitContext {
  savedViewId: string | null;
  currentSpec: GraphViewSpec;
  /** When true, the run may steer and query the view but must offer an agent rather than start one. */
  confirmBeforeDelegating?: boolean;
}

export interface UsePensieveSteeringSessionOptions {
  surfaceInstanceId: string;
  onViewSteered: (update: SteeredViewUpdate) => void;
}

const SURFACE_STEERING_SESSION_TYPE = 'surface_steering';

const HANDED_OFF_RUNNING_EVENTS = new Set([
  'agent_task_progress',
  'agent_progress_update',
  'agent_task_streaming',
  'dynamic_step_added',
  'dynamic_step_updated',
  'agent_task_step_detail',
]);

const HANDED_OFF_WAITING_EVENTS = new Set([
  'execution_approval_request',
  'checkpoint_waiting',
  'agent_task_blocker_waiting',
]);

/** Retained for the life of the web view so the transcript survives switching BasilBoard tabs. */
let sessionState: SteeringTranscriptState = createSteeringTranscript();
const sessionListeners = new Set<() => void>();

function readSession(): SteeringTranscriptState {
  return sessionState;
}

function subscribeToSession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

function applySessionUpdate(update: (current: SteeringTranscriptState) => SteeringTranscriptState): void {
  const next = update(sessionState);
  if (next === sessionState) return;
  sessionState = next;
  sessionListeners.forEach((listener) => listener());
}

/** Clears the retained transcript for tests that mount the Pensieve more than once. */
export function resetPensieveSteeringSession(): void {
  applySessionUpdate(() => createSteeringTranscript());
}

function newClientTaskId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `glt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function newNoteId(): string {
  return `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function readString(payload: Record<string, unknown>, key: string): string {
  const value = payload[key];
  return typeof value === 'string' ? value.trim() : '';
}

function progressLabelFromEvent(eventType: string, payload: Record<string, unknown>): string | null {
  const toolName = readString(payload, 'tool_name');
  const nextStep =
    readString(payload, 'message')
    || readString(payload, 'description')
    || readString(payload, 'summary')
    || readString(payload, 'step')
    || readString(payload, 'title')
    || (toolName ? `Using ${toolName}` : '')
    || readString(payload, 'details')
    || (eventType === 'agent_task_streaming' ? 'Drafting response...' : '');
  if (!nextStep) return null;
  const clean = nextStep.replace(/\s+/g, ' ').trim();
  return clean.length > 96 ? `${clean.slice(0, 93)}...` : clean;
}

function resultMessage(payload: Record<string, unknown>): string {
  return readString(payload, 'message') || readString(payload, 'result') || 'Finished.';
}

function handedOffResultStatus(payload: Record<string, unknown>): HandedOffTaskStatus {
  return payload.success === false || payload.status === 'failed' ? 'failed' : 'completed';
}

export function usePensieveSteeringSession({ surfaceInstanceId, onViewSteered }: UsePensieveSteeringSessionOptions) {
  const state = useSyncExternalStore(subscribeToSession, readSession, readSession);
  const onViewSteeredRef = useRef(onViewSteered);
  onViewSteeredRef.current = onViewSteered;

  useEffect(() => {
    applySessionUpdate(clearOverrideTurn);
  }, []);

  useEffect(() => {
    if (typeof basilBoardWebSocket?.subscribe !== 'function') return undefined;
    return basilBoardWebSocket.subscribe((event) => {
      const payload = event as unknown as Record<string, unknown>;
      const eventType = readString(payload, 'event_type') || readString(payload, 'type');

      if (eventType === 'graph_view_steered') {
        const targetSurface = readString(payload, 'surface_instance_id');
        if (targetSurface && targetSurface !== surfaceInstanceId) return;
        const spec = (payload.spec as GraphViewSpec | undefined) ?? null;
        const reply = readString(payload, 'summary') || readString(payload, 'reply') || 'Updated the view.';
        onViewSteeredRef.current({
          spec,
          result: (payload.result as GraphViewResult | undefined) ?? null,
          layoutExplicitlySet: payload.layout_explicitly_set === true,
          summary: readString(payload, 'summary') || readString(payload, 'reply') || null,
        });
        const targetTurnId = readSession().activeTurnId ?? findLatestTurnId(readSession());
        if (!targetTurnId) {
          applySessionUpdate((current) => appendNote(current, newNoteId(), reply));
        } else if (spec) {
          applySessionUpdate((current) => completeTurnReshaped(current, targetTurnId, reply));
        } else {
          applySessionUpdate((current) => completeTurnAnswered(current, targetTurnId, reply));
        }
        return;
      }

      if (eventType === 'graph_delegation_proposed') {
        const targetSurface = readString(payload, 'surface_instance_id');
        if (targetSurface && targetSurface !== surfaceInstanceId) return;
        const proposalPrompt = readString(payload, 'prompt');
        if (!proposalPrompt) return;
        const turnId = readSession().activeTurnId ?? findLatestTurnId(readSession());
        if (!turnId) return;
        applySessionUpdate((current) =>
          appendDelegationProposal(current, newNoteId(), turnId, proposalPrompt, readString(payload, 'summary')),
        );
        return;
      }

      if (eventType === 'graph_reply_drafted') {
        const targetSurface = readString(payload, 'surface_instance_id');
        if (targetSurface && targetSurface !== surfaceInstanceId) return;
        const entityId = readString(payload, 'entity_id');
        const draftText = readString(payload, 'draft_text');
        if (!entityId || !draftText) return;
        const turnId = readSession().activeTurnId ?? findLatestTurnId(readSession());
        if (!turnId) return;
        applySessionUpdate((current) =>
          appendReplyDraft(current, newNoteId(), turnId, {
            entityId,
            entityType: readString(payload, 'entity_type'),
            displayName: readString(payload, 'display_name'),
            draftText,
            summary: readString(payload, 'summary'),
          }),
        );
        return;
      }

      const agentTaskId = readString(payload, 'agent_task_id');
      const rootTaskId = readString(payload, 'root_task_id');
      if (!agentTaskId && !rootTaskId) return;
      const isSteeringTagged = payload.session_type === SURFACE_STEERING_SESSION_TYPE;

      const correlatedTurnId = findTurnIdForTask(readSession(), agentTaskId, rootTaskId);
      if (isSteeringTagged) {
        if (!correlatedTurnId || correlatedTurnId !== readSession().activeTurnId) return;
        if (eventType === 'agent_task_result') {
          applySessionUpdate((current) => completeTurnAnswered(current, correlatedTurnId, resultMessage(payload)));
        } else {
          const label = progressLabelFromEvent(eventType, payload);
          if (label) applySessionUpdate((current) => setTurnProgress(current, correlatedTurnId, label));
        }
        return;
      }
      if (correlatedTurnId) {
        applySessionUpdate((current) => markTurnHandedOff(current, correlatedTurnId, correlatedTurnId));
      }

      const handedOffId = findHandedOffTaskId(readSession(), agentTaskId, rootTaskId);
      if (!handedOffId) return;
      if (eventType === 'agent_task_result') {
        applySessionUpdate((current) =>
          setHandedOffTaskStatus(current, handedOffId, handedOffResultStatus(payload), resultMessage(payload)),
        );
      } else if (eventType === 'agent_task_canceled') {
        applySessionUpdate((current) => setHandedOffTaskStatus(current, handedOffId, 'canceled'));
      } else if (HANDED_OFF_WAITING_EVENTS.has(eventType)) {
        applySessionUpdate((current) => setHandedOffTaskStatus(current, handedOffId, 'awaiting_input'));
      } else if (HANDED_OFF_RUNNING_EVENTS.has(eventType)) {
        // A different task id in the same chain is a follow-up run that may restart a finished agent; late events from the finished task itself may not.
        const isFollowUpRun = Boolean(agentTaskId) && agentTaskId !== handedOffId;
        applySessionUpdate((current) => setHandedOffTaskStatus(current, handedOffId, 'running', null, isFollowUpRun));
      }
    });
  }, [surfaceInstanceId]);

  const runTurn = useCallback(async (prompt: string, context: SteeringSubmitContext, delegationConfirmed: boolean) => {
    const trimmed = prompt.trim();
    if (!trimmed || readSession().activeTurnId) return;
    const turnId = newClientTaskId();
    const recentTurns = recentTurnsForContext(readSession());
    // Register the turn before the HTTP call so WebSocket progress arriving during the synchronous /process request correlates immediately.
    applySessionUpdate((current) => setTurnProgress(startTurn(current, turnId, trimmed), turnId, 'Analyzing request...'));
    try {
      const resp = await submitPensieveAgentPrompt({
        prompt: trimmed,
        agentTaskId: turnId,
        surfaceInstanceId,
        savedViewId: context.savedViewId,
        currentSpec: context.currentSpec,
        recentTurns,
        confirmBeforeDelegating: context.confirmBeforeDelegating,
        delegationConfirmed,
      });
      if (!resp.success) {
        applySessionUpdate((current) => failTurn(current, turnId, resp.message || 'Could not process request.'));
        return;
      }
      const cleanMessage = resp.message?.trim() ?? '';
      applySessionUpdate((current) => completeTurnAnswered(current, turnId, cleanMessage || null));
    } catch (err: unknown) {
      applySessionUpdate((current) => failTurn(current, turnId, err instanceof Error ? err.message : 'Failed to ask Basil.'));
    }
  }, [surfaceInstanceId]);

  const submitPrompt = useCallback(
    (prompt: string, context: SteeringSubmitContext) => runTurn(prompt, context, false),
    [runTurn],
  );

  /** The user approved a proposal: run its prompt as a confirmed turn, which the backend escalates to a visible agent task. */
  const startDelegation = useCallback(async (proposalId: string, context: SteeringSubmitContext) => {
    const proposal = findDelegationProposal(readSession(), proposalId);
    if (!proposal || proposal.status !== 'proposed' || readSession().activeTurnId) return;
    applySessionUpdate((current) => setDelegationProposalStatus(current, proposalId, 'starting'));
    await runTurn(proposal.prompt, context, true);
    applySessionUpdate((current) => setDelegationProposalStatus(current, proposalId, 'started'));
  }, [runTurn]);

  const dismissDelegation = useCallback((proposalId: string) => {
    applySessionUpdate((current) => setDelegationProposalStatus(current, proposalId, 'dismissed'));
  }, []);

  const markReplyDraft = useCallback((draftId: string, status: 'sent' | 'dismissed') => {
    applySessionUpdate((current) => setReplyDraftStatus(current, draftId, status));
  }, []);

  const appendSessionNote = useCallback((text: string, agentTaskId: string | null = null) => {
    applySessionUpdate((current) => appendNote(current, newNoteId(), text, agentTaskId));
  }, []);

  const releaseOverrideTurn = useCallback(() => {
    applySessionUpdate(clearOverrideTurn);
  }, []);

  const startNewConversation = useCallback(() => {
    applySessionUpdate(() => createSteeringTranscript());
  }, []);

  return {
    transcript: state,
    isSubmitting: state.activeTurnId !== null,
    submitPrompt,
    startDelegation,
    dismissDelegation,
    markReplyDraft,
    appendSessionNote,
    releaseOverrideTurn,
    startNewConversation,
  };
}
