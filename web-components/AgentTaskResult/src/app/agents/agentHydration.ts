import type { AgentStatus, AgentTaskDetail, CheckpointData, PersistedThinkingSegment, TimelineEntry } from '../../types';
import { normalizePersistedThinkingSegments } from '../../types';
import { parseAgentTaskPresentationSummaryForTask } from '../../artifacts/artifactContract';
import * as api from '../../services/api';
import { approvalExplanationFromContext } from '../../services/approvalExplanation';
import { responseTimeLimitFromContext } from '../../components/interaction/responseTimeLimit';
import { agentStore } from '../../store/agentStore';
import { normalizeCheckpointData } from '../../store/agentStore/checkpointNormalization';
import { earliestTimelineMs } from '../../store/agentStore/timelineBackfill';
import { mergeEarlierThinkingSegments } from '../../store/agentStore/thinkingBackfill';
import { clearLiveGap, liveGapStart } from '../../store/liveActivityClock';
import { buildDurableFollowUpHistoryBeforeActiveChild } from './followUpHistory';

export function backendStatusToAgentStatus(status: string): AgentStatus | null {
  switch (status) {
    case 'routing':
    case 'processing':
    case 'capturing':
    case 'completed':
    case 'failed':
      return status;
    case 'awaiting_user_input':
    case 'needs_clarification':
      return 'awaitingInput';
    case 'paused':
      return 'paused';
    default:
      return null;
  }
}

export function isInFlightAgentStatus(status: string | undefined): boolean {
  return status === 'capturing' || status === 'routing' || status === 'processing';
}

const pendingHydrationRetries = new Set<string>();
const hydrationRequestTokens = new Map<string, number>();

export type HydrationOutcome = 'hydrated' | 'retrying' | 'unavailable' | 'superseded';

function scheduleHydrationRetry(agentTaskId: string): void {
  if (pendingHydrationRetries.has(agentTaskId)) return;
  pendingHydrationRetries.add(agentTaskId);
  window.setTimeout(() => {
    pendingHydrationRetries.delete(agentTaskId);
    void hydrateAgentFromBackend(agentTaskId);
  }, 1500);
}

// The question a follow-up turn is waiting on. The chain list carries no `checkpoint_data` for a follow-up (only a turn's own detail does), so a reopened window that rebuilt the card from the chain alone showed a bare answer box with no options and none of the content being approved. Reading the waiting turn itself gives the same question the live event carried. A failed read returns nothing and leaves the caller on its recovery path.
async function readFollowUpCheckpointData(
  followUpId: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const own = await api.getAgentTaskDetail(followUpId);
    return own.status === 'awaiting_user_input' ? own.checkpoint_data : undefined;
  } catch (error) {
    console.warn('[AgentTaskResult] Could not read the waiting turn for its question', { followUpId, error });
    return undefined;
  }
}

async function restoreAwaitingCheckpoint(
  storeAgentTaskId: string,
  sessionAgentTaskId: string,
  detail: Pick<AgentTaskDetail, 'status' | 'result_message' | 'checkpoint_data'>,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  if (!isCurrent()) return;
  if (detail.status !== 'awaiting_user_input' && detail.status !== 'needs_clarification') return;

  const currentAgent = agentStore.getAgent(storeAgentTaskId);
  if (!currentAgent || currentAgent.status === 'completed' || currentAgent.status === 'failed') return;
  // A card already on screen is left alone, except the plain recovery prompt: it was only a stand-in for a question that could not be read, so the real question replaces it as soon as one can be.
  const shownCheckpoint = currentAgent.currentCheckpoint;
  const showsRecoveryPrompt = shownCheckpoint?.metadata?.source === 'checkpoint_recovery';
  if (shownCheckpoint && !showsRecoveryPrompt) return;

  const checkpoint = normalizeCheckpointData(sessionAgentTaskId, detail.checkpoint_data);
  if (checkpoint) {
    agentStore.showCheckpoint(storeAgentTaskId, checkpoint);
    return;
  }
  // Nothing better than the stand-in is available yet, so it stays.
  if (showsRecoveryPrompt) return;

  try {
    const checkpointStatus = await api.getCheckpointStatus(sessionAgentTaskId);
    if (!isCurrent()) return;
    const latestAgent = agentStore.getAgent(storeAgentTaskId);
    if (!latestAgent || latestAgent.status === 'completed' || latestAgent.status === 'failed' || latestAgent.currentCheckpoint) return;

    if (checkpointStatus.can_resume) {
      const fallbackCheckpoint: CheckpointData = {
        checkpoint_id: `recovered-${sessionAgentTaskId}`,
        session_agent_task_id: sessionAgentTaskId,
        prompt: detail.result_message?.trim() || 'Basil is waiting for your input. Reply to continue this task.',
        input_type: 'data',
        metadata: { source: 'checkpoint_recovery' },
      };
      agentStore.showCheckpoint(storeAgentTaskId, fallbackCheckpoint);
      return;
    }

    // The detail this recovery started from can predate an answer the user just gave: approving clears the pending request before the task leaves its waiting status, so "waiting with nothing pending" is also what a task that is already resuming looks like. Read the status again and only call the request unresumable when the backend still has the task waiting, otherwise a healthy resumed task is marked failed here while it keeps running.
    const confirmedDetail = await api.getAgentTaskDetail(sessionAgentTaskId);
    if (!isCurrent()) return;
    if (confirmedDetail.status !== 'awaiting_user_input' && confirmedDetail.status !== 'needs_clarification') return;
    const confirmedAgent = agentStore.getAgent(storeAgentTaskId);
    if (!confirmedAgent || confirmedAgent.status === 'completed' || confirmedAgent.status === 'failed' || confirmedAgent.currentCheckpoint) return;

    agentStore.setError(storeAgentTaskId, 'The saved input request is no longer resumable. Retry the task to start a new run.');
    agentStore.updateStatus(storeAgentTaskId, 'failed');
  } catch (error) {
    console.warn('[AgentTaskResult] Failed to recover awaiting checkpoint', { storeAgentTaskId, error });
  }
}

async function restorePendingExecutionApproval(
  storeAgentTaskId: string,
  sessionAgentTaskId: string,
  isCurrent: () => boolean = () => true,
): Promise<boolean> {
  if (!isCurrent()) return false;
  const currentAgent = agentStore.getAgent(storeAgentTaskId);
  if (!currentAgent || currentAgent.status === 'completed' || currentAgent.status === 'failed') {
    return false;
  }

  try {
    // Refreshing only reads. An approval the backend lists as orphaned is not shown, and nothing is canceled or failed from here: a restart retires its own leftovers at startup, and a refresh that lands while a new approval is still being registered would otherwise cancel a live one and fail the running task.
    const { approvals } = await api.getPendingExecutionApprovals(sessionAgentTaskId);
    if (!isCurrent()) return false;
    const latestAgent = agentStore.getAgent(storeAgentTaskId);
    if (!latestAgent || latestAgent.status === 'completed' || latestAgent.status === 'failed') {
      return false;
    }
    for (const approval of approvals) {
      agentStore.showApproval(storeAgentTaskId, {
        approval_id: approval.approval_id,
        agent_task_id: approval.agent_task_id,
        command: approval.command,
        reason: approval.reason,
        risk_level: approval.risk_level,
        generalized_pattern: approval.generalized_pattern,
        risk_metadata: approval.risk_metadata ?? undefined,
        script_content: approval.script_content ?? undefined,
        execution_type: approval.execution_type,
        revision: approval.revision,
        ...approvalExplanationFromContext(approval.context),
        ...responseTimeLimitFromContext(approval.context),
      });
    }
    const restoredCommandInputs = await restorePendingCommandInputs(storeAgentTaskId, sessionAgentTaskId, isCurrent);
    if (!isCurrent()) return false;
    if (approvals.length > 0) {
      agentStore.updateProgressStep(storeAgentTaskId, 'Waiting for your approval', true, false);
      agentStore.updateStep(storeAgentTaskId, 'Waiting for your approval');
      return true;
    }
    if (restoredCommandInputs > 0) {
      agentStore.updateProgressStep(storeAgentTaskId, 'Waiting for your input', true, false);
      agentStore.updateStep(storeAgentTaskId, 'Waiting for your input');
      return true;
    }
    return false;
  } catch (error) {
    console.warn('[AgentTaskResult] Failed to recover pending execution approval', {
      storeAgentTaskId,
      error,
    });
    return false;
  }
}

async function restorePendingCommandInputs(
  storeAgentTaskId: string,
  sessionAgentTaskId: string,
  isCurrent: () => boolean = () => true,
): Promise<number> {
  try {
    const { requests } = await api.getPendingCommandInputs(sessionAgentTaskId);
    if (!isCurrent()) return 0;
    const latestAgent = agentStore.getAgent(storeAgentTaskId);
    if (!latestAgent || latestAgent.status === 'completed' || latestAgent.status === 'failed') {
      return 0;
    }
    for (const pending of requests) {
      agentStore.showApproval(storeAgentTaskId, {
        approval_id: pending.request_id,
        agent_task_id: pending.agent_task_id,
        command: pending.command,
        reason: `The command is asking for input: ${pending.prompt}`,
        risk_level: pending.secret ? 'medium' : 'low',
        execution_type: 'command_input',
        command_input: pending,
      });
    }
    return requests.length;
  } catch (error) {
    console.warn('[AgentTaskResult] Failed to recover pending command input', {
      storeAgentTaskId,
      error,
    });
    return 0;
  }
}

async function restorePendingProviderInteraction(
  storeAgentTaskId: string,
  sessionAgentTaskId: string,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  if (!isCurrent()) return;
  const currentAgent = agentStore.getAgent(storeAgentTaskId);
  if (!currentAgent || currentAgent.status === 'completed' || currentAgent.status === 'failed' || currentAgent.currentCheckpoint) {
    return;
  }

  try {
    const { interaction } = await api.getPendingProviderInteraction(sessionAgentTaskId);
    if (!isCurrent()) return;
    const latestAgent = agentStore.getAgent(storeAgentTaskId);
    if (!interaction || !latestAgent || latestAgent.status === 'completed' || latestAgent.status === 'failed' || latestAgent.currentCheckpoint) {
      return;
    }
    agentStore.showCheckpoint(storeAgentTaskId, {
      checkpoint_id: interaction.id,
      session_agent_task_id: sessionAgentTaskId,
      prompt: interaction.message,
      input_type: 'provider_form',
      fields: interaction.fields,
      metadata: { source: 'provider_user_input' },
    });
  } catch (error) {
    console.warn('[AgentTaskResult] Failed to recover pending provider interaction', {
      storeAgentTaskId,
      error,
    });
  }
}

// While a task is live, WebSocket progress is the freshest source, but a dropped socket loses events for good. The backend persists progress as it happens, so when the feed was interrupted (or a window opened mid-run and shows nothing yet) the persisted entries are merged back in. A task whose feed never broke is left alone: live and persisted entries are separate records, and merging them when nothing was lost would risk near-duplicate rows.
function backfillProgressMissedByLiveFeed(agentTaskId: string, durableTimeline: TimelineEntry[]): void {
  const gapStart = liveGapStart(agentTaskId);
  const localTimeline = agentStore.getAgent(agentTaskId)?.executionTimeline ?? [];
  const showsNothingYet = localTimeline.length === 0;
  if (gapStart === undefined && !showsNothingYet) {
    // A window opened mid-run is handed the live feed from that moment on, so the first event to land (often the question the run is waiting on) can arrive before this hydration and leave the thread showing only that. Nothing the feed delivers can ever precede its first event, so everything persisted before it is history this window missed.
    const firstLiveMs = earliestTimelineMs(localTimeline);
    if (firstLiveMs !== undefined) agentStore.backfillDurableTimeline(agentTaskId, durableTimeline, 0, firstLiveMs);
    return;
  }
  agentStore.backfillDurableTimeline(agentTaskId, durableTimeline, gapStart ?? 0);
  clearLiveGap(agentTaskId);
}

// Persisted reasoning exists for a run that is paused, finished, or parked on a question. A window opened mid-run holds only the reasoning streamed since it opened, so the earlier persisted segments are restored in front of it.
function restoreEarlierThinkingSegments(agentTaskId: string, persisted: PersistedThinkingSegment[] | undefined): void {
  const local = agentStore.getAgent(agentTaskId)?.thinkingSegments ?? [];
  const merged = mergeEarlierThinkingSegments(local, normalizePersistedThinkingSegments(persisted));
  if (merged !== local) agentStore.setThinkingSegments(agentTaskId, merged);
}

// A chain opened through the live path starts as a bare store entry, and only the newest turn is hydrated into it, so the turns before it were missing from the thread (and from the sidebar's chain title) until the window was reopened from history. The durable turns before the active one are loaded here. They only replace what the entry already holds when they are more complete, so history accumulated live is never shortened.
function seedDurableChainHistory(agentTaskId: string, detail: AgentTaskDetail, activeTurnId: string): void {
  const durableHistory = buildDurableFollowUpHistoryBeforeActiveChild(detail, activeTurnId);
  const heldCount = agentStore.getAgent(agentTaskId)?.agentTaskHistory.length ?? 0;
  if (durableHistory.length > heldCount) {
    agentStore.setAgentTaskHistory(agentTaskId, durableHistory);
  }
}

// Used right after a typed follow-up starts on a chain this window opened live and so holds only part of. The backend row of the new turn may not exist yet, which is fine: the active turn is excluded either way.
export async function seedDurableFollowUpHistory(rootTaskId: string, activeChildId: string): Promise<void> {
  // Seeding is best-effort and must never get in the way of submitting the follow-up, so every failure is contained here.
  try {
    const detail = await api.getAgentTaskDetail(rootTaskId);
    if (agentStore.getCurrentTurnTaskId(rootTaskId) !== activeChildId) return;
    // A chain opened live has no generated title yet, and the sidebar would name it after the turn on display.
    agentStore.updateAgentTaskTitle(rootTaskId, detail.title);
    seedDurableChainHistory(rootTaskId, detail, activeChildId);
  } catch (error) {
    console.debug('[AgentTaskResult] Failed to seed durable follow-up history', { rootTaskId, activeChildId, error });
  }
}

// Reconciles the local agentStore entry for ``agentTaskId`` against the
// backend's authoritative state. Used by every code path that "opens"
// an existing agent task without knowing whether it is in-flight, terminal,
// or doesn't exist on the backend at all.
export function hydrateAgentFromBackend(agentTaskId: string): Promise<HydrationOutcome> {
  const requestToken = (hydrationRequestTokens.get(agentTaskId) ?? 0) + 1;
  hydrationRequestTokens.set(agentTaskId, requestToken);
  const isCurrentRequest = () => hydrationRequestTokens.get(agentTaskId) === requestToken;
  const isActiveLocalAgentTask = (agent: ReturnType<typeof agentStore.getAgent>): boolean => {
    if (!agent) return false;
    return isInFlightAgentStatus(agent.status) || agent.status === 'awaitingInput';
  };

  const isWithinPersistenceGrace = (agent: ReturnType<typeof agentStore.getAgent>, graceMs = 30_000): boolean => {
    if (!agent?.timestamp) return false;
    const startedAt = Date.parse(agent.timestamp);
    if (Number.isNaN(startedAt)) return false;
    return Date.now() - startedAt < graceMs;
  };

  return api.getAgentTaskDetail(agentTaskId)
    .then(async detail => {
      if (!isCurrentRequest()) return 'superseded';
      pendingHydrationRetries.delete(agentTaskId);
      agentStore.clearTransientAgent(agentTaskId);
      // When this task has follow-ups, the most recent follow-up is the
      // authoritative "current turn". Reading raw `detail.*` fields here
      // instead would silently clobber an already-correct chain hydration
      // (see hydrateDetachedChain in useHostBridge.ts) with the *root's own*
      // turn data, because the root's own backend record is independently
      // terminal the moment any follow-up exists -- this is what caused a
      // detached multi-run window to snap back to showing run 1 after
      // correctly hydrating run 3: this function can race hydrateDetachedChain
      // via App.tsx's in-flight-status reconciliation effect and resolve later.
      const mostRecentFollowUp = detail.follow_ups?.length
        ? detail.follow_ups[detail.follow_ups.length - 1]
        : null;
      const turn = mostRecentFollowUp ?? detail;
      const isTerminal = turn.status === 'completed' || turn.status === 'failed';
      const isRetryPending = agentStore.getAgent(agentTaskId)?.isRetryPending === true;
      if (isTerminal && isRetryPending) {
        console.debug('[AgentTaskResult] Ignoring stale terminal hydration while retry is pending', {
          agentTaskId,
          backendStatus: turn.status,
        });
        return 'hydrated';
      }
      // A just-answered checkpoint can still read as awaiting input until the backend records the resume. Restoring it here would flash the answered card back during its exit transition.
      // The resume event ends that pending window, yet a read sent before the answer can still arrive after it. The answered checkpoint's id is remembered, so such a read is recognized by the checkpoint it reports and ignored too.
      const reportedCheckpoint = mostRecentFollowUp ? undefined : normalizeCheckpointData(agentTaskId, detail.checkpoint_data);
      const reportsAnsweredCheckpoint = Boolean(
        reportedCheckpoint && agentStore.isPromptAnswered(agentTaskId, reportedCheckpoint.checkpoint_id),
      );
      if (
        backendStatusToAgentStatus(turn.status) === 'awaitingInput'
        && (agentStore.getAgent(agentTaskId)?.isCheckpointResumePending === true || reportsAnsweredCheckpoint)
      ) {
        console.debug('[AgentTaskResult] Ignoring stale awaiting-input hydration while a checkpoint answer is being delivered', {
          agentTaskId,
        });
        return 'hydrated';
      }
      // A durable read that is no longer waiting proves the answer was delivered, so the card kept on screen while it was being sent can leave even if its resume event never arrived. A terminal read is left to updateStatus, which clears the prompt itself.
      const readStatus = backendStatusToAgentStatus(turn.status);
      if (
        !isTerminal
        && readStatus !== null
        && readStatus !== 'awaitingInput'
        && agentStore.getAgent(agentTaskId)?.isCheckpointResumePending === true
      ) {
        agentStore.settleAnsweredCheckpoint(agentTaskId);
      }
      agentStore.updateAgentTaskTitle(agentTaskId, detail.title);
      agentStore.updateAgentOrigin(agentTaskId, detail.origin_type, detail.origin_id);
      // A follow-up that was just submitted is not in the backend's follow_ups yet, so the newest durable turn is an earlier one. Applying it (a canceled turn most visibly) would overwrite the live card with that turn's prompt, timeline and canceled state.
      const pendingFollowUpId = agentStore.getActiveFollowUpId(agentTaskId);
      if (pendingFollowUpId && !detail.follow_ups?.some(followUp => followUp.id === pendingFollowUpId)) {
        console.debug('[AgentTaskResult] Ignoring hydration of an earlier turn while the active follow-up is not yet recorded', {
          agentTaskId,
          activeFollowUpId: pendingFollowUpId,
        });
        return 'hydrated';
      }
      agentStore.updateReasoningFallbackModelUsed(agentTaskId, turn.reasoning_fallback_model_used);
      agentStore.updateModelUsed(agentTaskId, turn.model_used);
      agentStore.updateOriginalModelId(agentTaskId, turn.model_id);
      // A follow-up that was just submitted is not in the backend's follow_ups yet. Until it is, resetting the current turn to the root's id would give the new turn the same id as the first turn it was snapshotted from, and the run rail would draw turn 1 twice.
      const activeFollowUpId = agentStore.getActiveFollowUpId(agentTaskId);
      const backendKnowsActiveFollowUp = !activeFollowUpId
        || Boolean(detail.follow_ups?.some(followUp => followUp.id === activeFollowUpId));
      if (backendKnowsActiveFollowUp) {
        agentStore.setCurrentTurnTaskId(agentTaskId, mostRecentFollowUp?.id || detail.id);
        agentStore.setCurrentTurnOrigin(agentTaskId, mostRecentFollowUp?.origin_type, mostRecentFollowUp?.origin_id);
      }
      // The earlier turns are loaded before the guard below, which ends this read early. Otherwise a chain a scheduled run opened here, and whose turn is finished while the window still counts it as active, was opened with only that turn in its thread.
      seedDurableChainHistory(agentTaskId, detail, mostRecentFollowUp?.id ?? detail.id);

      if (isTerminal && agentStore.hasActiveFollowUpTurn(agentTaskId)) {
        console.debug('[AgentTaskResult] Ignoring terminal parent hydration while follow-up is active', {
          agentTaskId,
          activeFollowUpId: agentStore.getActiveFollowUpId(agentTaskId),
          backendStatus: turn.status,
        });
        return 'hydrated';
      }

      const prompt = turn.original_prompt || detail.transcribed_prompt;
      if (prompt) {
        agentStore.updateAgentTaskText(agentTaskId, prompt);

        const agent = agentStore.getAgent(agentTaskId);
        if (agent?.currentStep === 'Transcribing audio') {
          agentStore.completeProgressStep(agentTaskId, 'Transcribing audio');
          agentStore.updateProgressStep(agentTaskId, 'Reading screen context', true, false);
          agentStore.updateStep(agentTaskId, 'Reading screen context');
        }
      }
      agentStore.updateAgentDisplayPromptMarkdown(agentTaskId, turn.display_prompt_markdown);

      const localStatus = backendStatusToAgentStatus(turn.status);
      if (localStatus && localStatus !== 'completed' && localStatus !== 'failed') {
        // A shell approval wait never changes the backend status, so the backend keeps reporting the task as running while the card is on screen. Applying that would drop the task out of its waiting state until the pending-approval read below put it back, and for that moment the run overview showed a running step and the rail replayed it. The status is held while an approval is showing and applied only if that read finds nothing left to wait on.
        const heldAgent = agentStore.getAgent(agentTaskId);
        const holdsApprovalWait = isInFlightAgentStatus(localStatus)
          && heldAgent?.status === 'awaitingInput'
          && heldAgent.showApprovalPrompt === true;
        if (!holdsApprovalWait) {
          agentStore.updateStatus(agentTaskId, localStatus);
        }
        const presentationSummary = parseAgentTaskPresentationSummaryForTask(
          agentTaskId,
          turn.agent_task_presentation_summary,
        );
        agentStore.setPresentationSummary(agentTaskId, presentationSummary);
        // A reopened task recovers from durable detail, but an older in-flight detail request must not clobber a live card snapshot.
        const hasLiveCards = (agentStore.getAgent(agentTaskId)?.delegatedProviderReportCards?.length ?? 0) > 0;
        if (!hasLiveCards) {
          agentStore.setDelegatedProviderReportCards(
            agentTaskId,
            presentationSummary?.delegatedProviderReportCards ?? [],
          );
        }
        // Pending approvals/checkpoints/provider interactions are keyed by the
        // actual in-flight backend task id, which is the follow-up's own id
        // once one exists -- not the root's id.
        if (localStatus === 'paused') {
          if ((agentStore.getAgent(agentTaskId)?.thinkingSegments?.length ?? 0) === 0) {
            agentStore.setThinkingSegments(agentTaskId, normalizePersistedThinkingSegments(turn.thinking_history));
          }
          if (turn.execution_timeline && turn.execution_timeline.length > 0) {
            agentStore.setExecutionTimeline(agentTaskId, turn.execution_timeline);
          }
          return 'hydrated';
        }
        const sessionAgentTaskId = mostRecentFollowUp?.id ?? agentTaskId;
        if (localStatus === 'awaitingInput') {
          const restoredApproval = await restorePendingExecutionApproval(agentTaskId, sessionAgentTaskId, isCurrentRequest);
          if (!isCurrentRequest()) return 'superseded';
          if (!restoredApproval) {
            await restorePendingProviderInteraction(agentTaskId, sessionAgentTaskId, isCurrentRequest);
            if (!isCurrentRequest()) return 'superseded';
            // The chain list returns checkpoint_data only for the root, and the root's own checkpoint would be stale for an active follow-up, so a follow-up's question is read from that turn itself.
            const waitingCheckpointData = mostRecentFollowUp
              ? await readFollowUpCheckpointData(mostRecentFollowUp.id)
              : detail.checkpoint_data;
            if (!isCurrentRequest()) return 'superseded';
            await restoreAwaitingCheckpoint(agentTaskId, sessionAgentTaskId, {
              status: turn.status,
              result_message: turn.result_message,
              checkpoint_data: waitingCheckpointData,
            }, isCurrentRequest);
            if (!isCurrentRequest()) return 'superseded';
          }
        } else {
          // A shell/execution-approval wait never flips the backend status to
          // awaiting_user_input (that status is reserved for the separate
          // collaborative-checkpoint flow), so an in-flight status here can
          // still have a live, un-actioned execution approval -- check for
          // one before falling back to the provider-interaction poll.
          const restoredApproval = await restorePendingExecutionApproval(agentTaskId, sessionAgentTaskId, isCurrentRequest);
          if (!isCurrentRequest()) return 'superseded';
          if (!restoredApproval) {
            if (holdsApprovalWait) {
              agentStore.updateStatus(agentTaskId, localStatus);
            }
            await restorePendingProviderInteraction(agentTaskId, sessionAgentTaskId, isCurrentRequest);
            if (!isCurrentRequest()) return 'superseded';
          }
        }
        if (turn.execution_timeline && turn.execution_timeline.length > 0) {
          agentStore.reconcileDurableArtifactTimeline(agentTaskId, turn.execution_timeline);
          backfillProgressMissedByLiveFeed(agentTaskId, turn.execution_timeline);
        }
        restoreEarlierThinkingSegments(agentTaskId, turn.thinking_history);
        // While the task is live, WebSocket progress is the freshest source.
        return 'hydrated';
      }

      if (isTerminal) {
        const presentationSummary = parseAgentTaskPresentationSummaryForTask(
          agentTaskId,
          turn.agent_task_presentation_summary,
        );
        agentStore.setPresentationSummary(agentTaskId, presentationSummary);
        agentStore.setDelegatedProviderReportCards(
          agentTaskId,
          presentationSummary?.delegatedProviderReportCards ?? [],
        );
        if (turn.result_message || (turn.files?.length ?? 0) > 0) {
          agentStore.setResult(agentTaskId, turn.result_message || '', turn.files || []);
          agentStore.setReferencePaths(agentTaskId, turn.reference_paths || []);
          agentStore.setConnectionReferences(agentTaskId, turn.connection_references || []);
        }
        const turnVerificationStatus = (
          turn.verification_status === 'pending' || turn.verification_status === 'resolved'
            ? turn.verification_status
            : undefined
        );
        const isPendingVerification = turnVerificationStatus === 'pending';
        const finalStatus = !isPendingVerification && turn.status === 'failed' ? 'failed' : 'completed';
        agentStore.updateStatus(agentTaskId, finalStatus);
        if (finalStatus === 'failed') {
          agentStore.setError(agentTaskId, turn.error_message || turn.result_message || 'Task failed');
        }
        agentStore.setVerificationStatus(agentTaskId, turnVerificationStatus);
        agentStore.setResultOutcome(
          agentTaskId,
          isPendingVerification ? undefined : turn.outcome,
          isPendingVerification ? 'neutral' : turn.result_severity,
        );
        agentStore.setSuggestedFollowUps(
          agentTaskId,
          !isPendingVerification && turn.outcome === 'success' ? turn.suggested_follow_ups : undefined,
        );
        agentStore.setThinkingSegments(
          agentTaskId,
          normalizePersistedThinkingSegments(turn.thinking_history),
        );
        if (turn.execution_timeline && turn.execution_timeline.length > 0) {
          agentStore.setExecutionTimeline(agentTaskId, turn.execution_timeline);
        }
      } else if (turn.status === 'canceled') {
        if (turn.execution_timeline && turn.execution_timeline.length > 0) {
          agentStore.setExecutionTimeline(agentTaskId, turn.execution_timeline);
        }
        agentStore.updateStatus(agentTaskId, 'failed');
        agentStore.markCanceled(agentTaskId);
      }
      return 'hydrated';
    })
    .catch((error) => {
      if (!isCurrentRequest()) return 'superseded';
      const agent = agentStore.getAgent(agentTaskId);
      const isActivePendingPersistence =
        isActiveLocalAgentTask(agent) && isWithinPersistenceGrace(agent);
      const hasLiveProgress =
        !!agent?.currentStep ||
        (agent?.progressSteps?.length ?? 0) > 0 ||
        (agent?.executionTimeline?.length ?? 0) > 0 ||
        (agent?.stepDetails?.length ?? 0) > 0;

      if (isActivePendingPersistence) {
        console.debug('[AgentTaskResult] Agent task detail not persisted yet; keeping active agent task alive', agentTaskId, error);
        agentStore.updateStatus(agentTaskId, 'processing');
        scheduleHydrationRetry(agentTaskId);
        return 'retrying';
      }

      if (hasLiveProgress) {
        console.warn('[AgentTaskResult] Ignoring agent-task detail hydration failure for live agent task', agentTaskId, error);
        if (isWithinPersistenceGrace(agent)) {
          scheduleHydrationRetry(agentTaskId);
        }
        return 'retrying';
      }

      if (agentStore.isTransientWithoutDurableData(agentTaskId)) {
        agentStore.removeAgent(agentTaskId);
        return 'unavailable';
      }

      agentStore.setError(agentTaskId, 'Task is no longer available.');
      agentStore.updateStatus(agentTaskId, 'failed');
      return 'unavailable';
    });
}

// Self-heals the case where a follow-up child's terminal or checkpoint WS event
// was missed. Polling hydrateAgentFromBackend(rootTaskId) alone cannot resolve
// this: the root's *own* turn already finished earlier in the chain, so its
// backend detail is already terminal, and hydrateAgentFromBackend
// deliberately ignores terminal-root hydration while a follow-up is active
// (see the isTerminal + hasActiveFollowUpTurn branch above) -- it's the
// *child's* status that is stale. All follow-up turn state lives merged
// onto the root's store entry (per agentStore.beginFollowUpTurn), and the
// child's own id has no store entry to hydrate into, so this fetches the
// child's detail directly and, once it has actually finished, applies it
// onto the root entry and clears the active-follow-up marker.
export function hydrateActiveFollowUpChild(rootTaskId: string, childId: string): Promise<void> {
  return api.getAgentTaskDetail(childId)
    .then(async detail => {
      if (agentStore.getActiveFollowUpId(rootTaskId) !== childId) {
        // Another follow-up has since started, or a live WS event already
        // resolved this one -- do not stomp on newer state.
        return;
      }

      const isTerminal = detail.status === 'completed' || detail.status === 'failed';
      if (detail.status === 'awaiting_user_input') {
        agentStore.updateStatus(rootTaskId, 'awaitingInput');
        if (detail.execution_timeline && detail.execution_timeline.length > 0) {
          agentStore.reconcileDurableArtifactTimeline(rootTaskId, detail.execution_timeline);
        }
        const isCurrentChild = () => agentStore.getActiveFollowUpId(rootTaskId) === childId;
        const restoredApproval = await restorePendingExecutionApproval(rootTaskId, childId, isCurrentChild);
        if (!restoredApproval) {
          await restoreAwaitingCheckpoint(rootTaskId, childId, detail, isCurrentChild);
        }
        return;
      }
      if (detail.status === 'paused') {
        agentStore.updateStatus(rootTaskId, 'paused');
        if (detail.execution_timeline && detail.execution_timeline.length > 0) {
          agentStore.reconcileDurableArtifactTimeline(rootTaskId, detail.execution_timeline);
        }
        return;
      }
      if (!isTerminal) {
        if (detail.execution_timeline && detail.execution_timeline.length > 0) {
          agentStore.reconcileDurableArtifactTimeline(rootTaskId, detail.execution_timeline);
          backfillProgressMissedByLiveFeed(rootTaskId, detail.execution_timeline);
        }
        // Mirrors the in-flight branch of hydrateAgentFromBackend: a
        // shell/execution-approval wait never flips status to
        // awaiting_user_input, so this genuinely-in-flight child can still
        // have a live, un-actioned execution approval to resurface.
        await restorePendingExecutionApproval(
          rootTaskId,
          childId,
          () => agentStore.getActiveFollowUpId(rootTaskId) === childId,
        );
        return;
      }

      const presentationSummary = parseAgentTaskPresentationSummaryForTask(
        childId,
        detail.agent_task_presentation_summary,
      );
      agentStore.setPresentationSummary(rootTaskId, presentationSummary);
      agentStore.setDelegatedProviderReportCards(
        rootTaskId,
        presentationSummary?.delegatedProviderReportCards ?? [],
      );
      if (detail.result_message || (detail.files?.length ?? 0) > 0) {
        agentStore.setResult(rootTaskId, detail.result_message || '', detail.files || []);
        agentStore.setReferencePaths(rootTaskId, detail.reference_paths || []);
        agentStore.setConnectionReferences(rootTaskId, detail.connection_references || []);
      }
      const detailVerificationStatus = (
        detail.verification_status === 'pending' || detail.verification_status === 'resolved'
          ? detail.verification_status
          : undefined
      );
      const isPendingVerification = detailVerificationStatus === 'pending';
      const finalStatus = !isPendingVerification && detail.status === 'failed' ? 'failed' : 'completed';
      agentStore.updateStatus(rootTaskId, finalStatus);
      if (finalStatus === 'failed') {
        agentStore.setError(rootTaskId, detail.error_message || detail.result_message || 'Task failed');
      }
      agentStore.setVerificationStatus(rootTaskId, detailVerificationStatus);
      agentStore.setResultOutcome(
        rootTaskId,
        isPendingVerification ? undefined : detail.outcome,
        isPendingVerification ? 'neutral' : detail.result_severity,
      );
      agentStore.setSuggestedFollowUps(
        rootTaskId,
        !isPendingVerification && detail.outcome === 'success' ? detail.suggested_follow_ups : undefined,
      );
      agentStore.setThinkingSegments(
        rootTaskId,
        normalizePersistedThinkingSegments(detail.thinking_history),
      );
      if (detail.execution_timeline && detail.execution_timeline.length > 0) {
        agentStore.setExecutionTimeline(rootTaskId, detail.execution_timeline);
      }
      agentStore.updateOriginalModelId(rootTaskId, detail.model_id);
      agentStore.updateModelUsed(rootTaskId, detail.model_used);
      agentStore.clearActiveFollowUpTurn(rootTaskId, childId);
    })
    .catch((error) => {
      console.debug('[AgentTaskResult] Failed to self-heal active follow-up child status', { rootTaskId, childId, error });
    });
}

