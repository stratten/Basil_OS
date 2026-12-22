import type {
  CheckpointData,
  CommandInputMetadata,
  ProviderPermissionApprovalMetadata,
  ResultSeverity,
  SettingsChangeApprovalMetadata,
  StepDetailEntry,
  StructuredFile,
  ThinkingSegment,
  WSEvent,
} from '../../types';
import { parseDelegatedProviderReportCardsForParent } from '../../artifacts/artifactContract';
import { approvalExplanationFromContext } from '../../services/approvalExplanation';
import { responseTimeLimitFromContext } from '../../components/interaction/responseTimeLimit';
import { BlockerEventAgentStore } from './blockerEventActions';
import { normalizeCheckpointPayload } from './checkpointNormalization';
import { parseAgentTaskArtifactEvent } from './artifactTimelineReconciliation';
import { deriveResultSeverity } from './timelineDetails';
import { noteLiveEvent } from '../liveActivityClock';
import { notifyTaskRenamed } from '../taskRename';
import { readSuggestedFollowUps } from './suggestedFollowUps';
import { isBackgroundStartEvent } from './backgroundOrigin';
import {
  isLiveProgressEvent,
  isTerminalProgressEvent,
  isWaitingPhaseEvent,
  isWaitingUserInteractionEvent,
  parseProgressEvent,
  settledInteractionId,
  timedOutInteractionId,
} from './progressEvent';

const SCHEDULED_RUN_ENVELOPE_EVENTS: ReadonlySet<string> = new Set([
  'scheduled_agent_task_run_started',
  'scheduled_agent_task_run_completed',
  'scheduled_agent_task_missed',
]);

// Sidecar metadata updates owned by dedicated stores (standing rules, checklist, entity graph, background jobs). They carry agent_task_id/root_task_id for scoping but do not represent agent execution; routing them here would register a phantom processing agent on historical tasks and collapse the follow-up box.
const SIDECAR_METADATA_EVENTS: ReadonlySet<string> = new Set([
  'agent_rules_updated',
  'agent_checklist_updated',
  'entity_graph_updated',
  'background_jobs_updated',
]);

// Every event type the switch in handleWSEvent acts on. An event of any other type has no handler, so for a task this window does not hold it could only open an entry that nothing fills in: a bare "Processing..." row, stamped with the moment the event arrived and marked unread. New backend event types start out in that group, so a type has to be added here deliberately before it can open a task.
const RUN_EVENT_TYPES: ReadonlySet<string> = new Set([
  'agent_task_progress',
  'agent_task_result',
  'agent_task_outcome_update',
  'agent_task_streaming',
  'agent_task_streaming_complete',
  'agent_task_canceled',
  'agent_task_paused',
  'step_progress_update',
  'dynamic_step_added',
  'dynamic_step_updated',
  'agent_task_step_detail',
  'agent_progress_update',
  'collaborative_checkpoint_request',
  'checkpoint_waiting',
  'checkpoint_resumed',
  'session_context_info',
  'agent_task_blocker_waiting',
  'agent_task_blocker_resolved',
  'execution_approval_request',
  'connection_secret_request',
  'connection_secret_cancel',
  'agent_task_origin',
  'delegated_provider_report_cards',
  'agent_task_artifact',
]);

// A question is accepted while paused: a paused run cannot ask one, so receiving it proves the run was resumed and this window missed that. Dropping it would leave the timeline saying "waiting for your answer" with nothing to answer.
const PAUSED_ACCEPTED_EVENTS = new Set([
  'agent_task_paused',
  'collaborative_checkpoint_request',
  'checkpoint_resumed',
  'agent_task_step_detail',
  'agent_task_origin',
  'agent_task_canceled',
]);

export class AgentStore extends BlockerEventAgentStore {
  private markCurrentTurnLive(
    agentTaskId: string,
    event: WSEvent,
    options: { allowTerminalRevival?: boolean } = {}
  ) {
    const eventType = event.event_type as string;
    const isResultStreamingEvent =
      eventType === 'agent_task_streaming' ||
      eventType === 'agent_task_streaming_complete';
    const isStreamingEvent = eventType === 'agent_task_streaming';
    const isActiveExecutionEvent = [
      'agent_task_progress',
      'agent_task_streaming',
      'agent_task_streaming_complete',
      'step_progress_update',
      'dynamic_step_added',
      'dynamic_step_updated',
      'agent_task_step_detail',
      'agent_progress_update',
    ].includes(eventType);

    this.clearPendingStepTimer(agentTaskId);
    this.updateAgent(agentTaskId, a => {
      const priorStatus = a.status;
      const hadStreamedOrPartialText =
        typeof a.result === 'string' && a.result.trim().length > 0;

      // Terminal tasks should not have live noise clear the finished snapshot.
      // Only explicit trusted resume events may move the row back to processing.
      if (priorStatus === 'completed' || priorStatus === 'failed' || priorStatus === 'paused') {
        if (!options.allowTerminalRevival) {
          if (isResultStreamingEvent) {
            a.isStreaming = isStreamingEvent;
          }
          return;
        }
        if (priorStatus === 'failed') {
          a.errorMessage = undefined;
        }
        if (isResultStreamingEvent) {
          a.isStreaming = isStreamingEvent;
        }
      }

      // A question the user has not answered stays open through the backend's heartbeat. It sends an agent_progress_update and an in-progress dynamic_step_updated every 20 seconds for a running tool call, and the question is asked from inside one, so they keep arriving while it waits and say nothing about the user having answered. Other progress (a new phase, streamed text, a new step) still shows the run has moved on, and an answer this window has just submitted (isCheckpointResumePending) is settled as before.
      const isToolHeartbeat = eventType === 'agent_progress_update'
        || (eventType === 'dynamic_step_updated' && event.status === 'in_progress');
      const holdsOpenQuestion = isToolHeartbeat
        && Boolean(a.currentCheckpoint)
        && !a.isCheckpointResumePending
        && priorStatus === 'awaitingInput';

      if (!holdsOpenQuestion) a.status = 'processing';
      a.errorMessage = undefined;
      a.isRetryPending = false;
      // A live event proves the resume was accepted, so durable reads are trustworthy again.
      a.isCheckpointResumePending = false;
      if (isActiveExecutionEvent && !holdsOpenQuestion) {
        // A real execution event is authoritative evidence that a previously
        // shown checkpoint is no longer awaiting input. This self-heals a
        // missed checkpoint_resumed event and prevents a stale overlay from
        // forcing the warning bubble or reopening collapsed chrome.
        a.checkpointAvailable = false;
        a.showCheckpointPrompt = false;
        a.currentCheckpoint = undefined;
        a.inlineCheckpoint = undefined;
      }

      // Do not clear the live result while final-synthesis chunks stream; clearing
      // here caused visible flicker when many agent_task_streaming events arrived.
      // Also keep showing accumulated text after streaming_complete while the backend
      // runs finalizer verification (agent_progress_update, etc.); otherwise the UI
      // goes blank until agent_task_result.
      const activePipelineStatus =
        priorStatus === 'routing' ||
        priorStatus === 'capturing' ||
        priorStatus === 'processing' ||
        priorStatus === 'awaitingInput';
      const preserveAccumulatedResult =
        isResultStreamingEvent ||
        (options.allowTerminalRevival && hadStreamedOrPartialText) ||
        (hadStreamedOrPartialText && activePipelineStatus);

      if (!preserveAccumulatedResult) {
        a.result = '';
        a.structuredFiles = [];
        a.suggestedFollowUps = undefined;
      }
      a.isStreaming = isStreamingEvent;
    });
  }

  // The backend writes a task's short title a few seconds after the task starts. Until this event arrives the sidebar row and header show the prompt text. Only the entry for this very task takes the title: a follow-up turn routes to its chain root, whose title is the first one it received.
  private handleTaskTitleEvent(event: WSEvent) {
    const taskId = event.agent_task_id;
    if (typeof taskId !== 'string' || typeof event.title !== 'string') return;
    // A title the person typed, here or in another window, replaces the current one wherever it is shown, including the lists and the open task that this store does not hold.
    if (event.custom === true) {
      const title = event.title.trim();
      if (!title) return;
      this.renameAgentTask(taskId, title);
      notifyTaskRenamed({ rootTaskId: taskId, title });
      return;
    }
    if (this.followUpToParent.has(taskId) || !this.agents.has(taskId)) return;
    this.updateAgentTaskTitle(taskId, event.title);
  }

  // The entry whose displayed turn is `taskId`, when that turn is not itself an entry. Only the turn on display counts; see the routing in handleWSEvent.
  private findEntryDisplayingTurn(taskId: string): string | undefined {
    for (const [entryId, agent] of this.agents) {
      if (entryId !== taskId && agent.currentTurnTaskId === taskId) return entryId;
    }
    return undefined;
  }

  // --- WebSocket event handling ---

  handleWSEvent(event: WSEvent) {
    const eventType = event.event_type as string;
    const artifactTimelineEntry = eventType === 'agent_task_artifact'
      ? parseAgentTaskArtifactEvent(event)
      : undefined;
    if (eventType === 'agent_task_artifact' && !artifactTimelineEntry) return;

    // These announce a schedule's run to the Scheduled Runs panel and the missed-run toast, which read the socket themselves. They carry the run's task id and arrive before agent_task_origin, so treating one as a task event would register the run and select it ahead of the event that marks it as Basil's own, pulling the reader away from whatever they have open.
    if (SCHEDULED_RUN_ENVELOPE_EVENTS.has(eventType)) return;

    // Dedicated sidecar stores handle these updates directly; do not register a phantom live agent run when a historical task receives one.
    if (SIDECAR_METADATA_EVENTS.has(eventType)) return;

    // Ephemeral surface-steering tasks (e.g. Pensieve view steering) are excluded from the AgentTaskResult widget regardless of event type.
    if (event.session_type === 'surface_steering') return;

    // A generated title only renames a task this window already holds, so it is handled before the routing below, which would register an unknown task and select it.
    if (eventType === 'agent_task_title') {
      this.handleTaskTitleEvent(event);
      return;
    }

    // A turn replaced by a newer follow-up ends that turn only. Applying it to the chain would mark the whole conversation canceled, and the newer turn's own events would then be ignored by any window that did not send the follow-up. The replaced turn is shown as superseded from its stored record.
    if (eventType === 'agent_task_canceled' && typeof event.superseded_by === 'string' && event.superseded_by.trim()) return;

    const sourceAgentTaskId = event.agent_task_id;
    if (typeof sourceAgentTaskId !== 'string' || !sourceAgentTaskId.trim()) return;
    let agentTaskId = sourceAgentTaskId;
    const originalAgentTaskId = agentTaskId;

    const rootTaskId = event.root_task_id as string | undefined;
    const previousTaskId = event.previous_task_id as string | undefined;

    // An event with no handler never opens a task: it is dropped unless the window already holds the task or its chain.
    if (
      !RUN_EVENT_TYPES.has(eventType)
      && this.findOpenEntryForTask(sourceAgentTaskId) === undefined
      && !(typeof rootTaskId === 'string' && this.findOpenEntryForTask(rootTaskId) !== undefined)
    ) {
      return;
    }

    const explicitRootId = rootTaskId;
    const backgroundStart = isBackgroundStartEvent(eventType, event);

    if (explicitRootId && explicitRootId !== agentTaskId) {
      const originalId = agentTaskId;
      const isFirstMapping = !this.followUpToParent.has(originalId);
      // A turn that is already mapped keeps routing to the entry it was registered against. The host may have registered it under a turn id rather than the chain root, and re-resolving from the event's root would open a second entry that duplicates the run while the visible one receives nothing.
      const rootId = isFirstMapping
        ? this.resolveCanonicalRootId(explicitRootId)
        : this.resolveCanonicalRootId(originalId);
      if (isFirstMapping) {
        // A turn first met through a live event is never allowed to discard the reader's unsent text: this window may have loaded mid-run and missed the origin event, so a scheduled run can look exactly like a follow-up the reader sent. Turns the reader sends register through TextFollowUp or the host bridge with readerStarted.
        this.beginFollowUpTurn(originalId, rootId, undefined, undefined, undefined, { background: backgroundStart });
      }
      agentTaskId = rootId;
      // A chain that is open in its own window keeps that window's attention: this window learns of the new turn but does not move to it.
      const heldByDetachedWindow = this.isDetachedElsewhere(rootId);
      if (!this.agents.has(agentTaskId)) {
        this.registerAgent(agentTaskId, '', { select: !backgroundStart && !heldByDetachedWindow });
      }
      this.recordChainIdentity(agentTaskId, rootId, previousTaskId);
      if (isFirstMapping && !backgroundStart && !heldByDetachedWindow) {
        this.selectedAgentId = rootId;
      }
    } else if (this.followUpToParent.has(agentTaskId)) {
      const mappedTo = this.followUpToParent.get(agentTaskId)!;
      agentTaskId = mappedTo;
      this.recordChainIdentity(agentTaskId, rootTaskId, previousTaskId);
    } else {
      // An event with no chain identity can name a turn this window already shows on a chain it opened from history: opening a chain records the turn on display but never maps it, and a retry's first events (for example "Processing request") carry only the task id. Treating the id as a stranger would open a one-turn entry beside the real chain until a later event named the root. The turn on display is routed to its chain instead. Earlier turns are left out on purpose, so a late event for one of them is never applied as if it were live.
      const displayingRootId = this.agents.has(agentTaskId) ? undefined : this.findEntryDisplayingTurn(agentTaskId);
      if (displayingRootId) {
        this.followUpToParent.set(originalAgentTaskId, displayingRootId);
        agentTaskId = displayingRootId;
      } else if (!this.agents.has(agentTaskId)) {
        if (eventType === 'agent_task_canceled') {
          console.log(`[AgentStore] Ignoring canceled event for unknown/deleted agent: ${agentTaskId}`);
          return;
        }
        console.log(`[AgentStore] WS new agent created: ${agentTaskId}`);
        this.registerAgent(agentTaskId, '', { select: !backgroundStart && !this.isDetachedElsewhere(agentTaskId) });
      }
      this.recordChainIdentity(agentTaskId, rootTaskId, previousTaskId);
    }

    if (this.isStaleTerminalForActiveTurn(originalAgentTaskId, agentTaskId, event)) {
      console.warn(`[AgentStore] Ignoring terminal event for stale turn: source=${originalAgentTaskId}, routed=${agentTaskId}, activeFollowUp=${this.activeFollowUpByParent.get(agentTaskId)}`);
      return;
    }

    if (this.isStaleOutcomeUpdateForActiveTurn(originalAgentTaskId, agentTaskId, event)) {
      console.warn(`[AgentStore] Ignoring stale outcome update: source=${originalAgentTaskId}, routed=${agentTaskId}, activeFollowUp=${this.activeFollowUpByParent.get(agentTaskId)}`);
      return;
    }

    const cancellationAllowedEvent = [
      'agent_task_canceled',
      'agent_task_origin',
    ].includes(eventType);
    const cancellationState = this.getAgent(agentTaskId);
    if ((cancellationState?.isCanceled || cancellationState?.isCanceling) && !cancellationAllowedEvent) {
      console.debug(`[AgentStore] Ignoring ${eventType} after cancellation started for ${agentTaskId}`);
      return;
    }

    if (
      cancellationState?.status === 'paused'
      && !isTerminalProgressEvent(event)
      && !PAUSED_ACCEPTED_EVENTS.has(eventType)
    ) {
      console.debug(`[AgentStore] Ignoring ${eventType} while ${agentTaskId} is paused`);
      return;
    }

    if (
      isLiveProgressEvent(event)
      && eventType !== 'checkpoint_waiting'
      && !isWaitingUserInteractionEvent(event)
      && !isWaitingPhaseEvent(event)
    ) {
      this.markCurrentTurnLive(agentTaskId, event, {
        allowTerminalRevival: eventType === 'checkpoint_resumed',
      });
    }

    noteLiveEvent(agentTaskId);

    switch (eventType) {
      case 'agent_task_progress':
        this.handleProgress(agentTaskId, event);
        break;
      case 'agent_task_result':
        this.handleResult(agentTaskId, event);
        break;
      case 'agent_task_outcome_update':
        this.handleOutcomeUpdate(agentTaskId, event);
        break;
      case 'agent_task_streaming':
        this.handleStreaming(agentTaskId, event);
        break;
      case 'agent_task_streaming_complete':
        this.handleStreamingComplete(agentTaskId, event);
        break;
      case 'agent_task_canceled':
        this.handleCanceled(agentTaskId);
        break;
      case 'agent_task_paused':
        this.handlePaused(agentTaskId, event);
        break;
      case 'step_progress_update':
        this.handleStepProgressUpdate(agentTaskId, event);
        break;
      case 'dynamic_step_added':
        this.handleDynamicStepAdded(agentTaskId, event);
        break;
      case 'dynamic_step_updated':
        this.handleDynamicStepUpdated(agentTaskId, event);
        break;
      case 'agent_task_step_detail':
        this.handleStepDetail(agentTaskId, event);
        break;
      case 'agent_progress_update':
        this.handleAgentProgress(agentTaskId, event);
        break;
      case 'collaborative_checkpoint_request':
        this.handleCheckpointRequest(agentTaskId, originalAgentTaskId, event);
        break;
      case 'checkpoint_waiting': {
        const waitingMessage = event.message as string || 'Waiting for input...';
        this.updateProgressStep(agentTaskId, waitingMessage, true, false);
        this.updateStep(agentTaskId, waitingMessage);
        break;
      }
      case 'checkpoint_resumed':
        this.markCheckpointResumeProcessing(agentTaskId, event.message as string || 'Resumed');
        // The backend confirming the resume ends the delivery window that the local submit opened.
        this.updateAgent(agentTaskId, a => { a.isCheckpointResumePending = false; });
        this.recordVisibleProgressUpdate(agentTaskId, event.message as string || 'Resumed', true, false);
        break;
      case 'session_context_info':
        this.recordVisibleProgressUpdate(agentTaskId, event.message as string || 'Context loaded', true, false);
        break;
      case 'agent_task_blocker_waiting':
        this.handleBlockerWaiting(agentTaskId, event);
        break;
      case 'agent_task_blocker_resolved':
        this.handleBlockerResolved(agentTaskId, event);
        break;
      case 'execution_approval_request':
        this.handleApprovalRequest(agentTaskId, originalAgentTaskId, event);
        break;
      case 'connection_secret_request':
        this.handleTokenConnectRequest(agentTaskId, event);
        break;
      case 'connection_secret_cancel':
        this.handleTokenConnectCancel(agentTaskId, event);
        break;
      case 'agent_task_origin': {
        const originType = event.origin_type;
        const originId = event.origin_id;
        if (
          typeof originType === 'string' && originType.trim()
          && typeof originId === 'string' && originId.trim()
        ) {
          // An event for a chain turn describes that turn, not the root: applying it to the root would relabel the whole task as agent-started.
          if (originalAgentTaskId !== agentTaskId) {
            this.setCurrentTurnOrigin(agentTaskId, originType, originId);
          } else {
            this.updateAgentOrigin(agentTaskId, originType, originId);
          }
        }
        break;
      }
      case 'delegated_provider_report_cards': {
        const cards = parseDelegatedProviderReportCardsForParent(
          originalAgentTaskId,
          event.delegated_provider_report_cards,
        );
        if (cards) {
          this.setDelegatedProviderReportCards(agentTaskId, cards);
        }
        break;
      }
      case 'agent_task_artifact': {
        this.upsertTimelineEntry(agentTaskId, artifactTimelineEntry!);
        break;
      }
      default:
        break;
    }

    this.clearTerminalFollowUpTurnIfNeeded(originalAgentTaskId, agentTaskId, event);
  }

  private isStaleTerminalForActiveTurn(originalAgentTaskId: string, routedAgentTaskId: string, event: WSEvent): boolean {
    if (!isTerminalProgressEvent(event)) return false;
    const activeFollowUpId = this.activeFollowUpByParent.get(routedAgentTaskId);
    return !!activeFollowUpId && activeFollowUpId !== originalAgentTaskId;
  }

  // A late outcome update (async cloud verification, ~30s post-turn) must not
  // clobber a newer turn's result if the user started a follow-up meanwhile.
  private isStaleOutcomeUpdateForActiveTurn(originalAgentTaskId: string, routedAgentTaskId: string, event: WSEvent): boolean {
    if ((event.event_type as string) !== 'agent_task_outcome_update') return false;
    const activeFollowUpId = this.activeFollowUpByParent.get(routedAgentTaskId);
    return !!activeFollowUpId && activeFollowUpId !== originalAgentTaskId;
  }

  private clearTerminalFollowUpTurnIfNeeded(originalAgentTaskId: string, routedAgentTaskId: string, event: WSEvent) {
    const parentId = this.followUpToParent.get(originalAgentTaskId);
    if (!parentId || parentId !== routedAgentTaskId) return;

    if (isTerminalProgressEvent(event)) {
      this.clearActiveFollowUpTurn(parentId, originalAgentTaskId);
    }
  }

  private handleProgress(agentTaskId: string, event: WSEvent) {
    if (this.isAgentCanceled(agentTaskId)) return;
    const streaming = event.streaming as boolean | undefined;
    if (streaming) {
      const partialResult = event.partial_result as string;
      if (partialResult) {
        this.appendStreamingResult(agentTaskId, partialResult);
      }
      return;
    }

    const parsed = parseProgressEvent(event);
    if (parsed.timelineEntry) this.upsertTimelineEntry(agentTaskId, parsed.timelineEntry);
    this.setCurrentActivityPhase(agentTaskId, parsed.currentPhase);
    const step = parsed.progressStep?.step;
    const status = event.status as string | undefined;
    const details = event.details as string | undefined;
    const transcription = (event.transcription as string | undefined) || (event.details as string | undefined);

    if (transcription && (!step || step === 'Analyzing request')) {
      this.updateAgentTaskText(agentTaskId, transcription);
    }

    if (step) {
      this.recordVisibleProgressUpdate(
        agentTaskId,
        step,
        parsed.progressStep?.isActive ?? (status === 'started' || status === 'in_progress'),
        parsed.progressStep?.isComplete ?? status === 'completed',
      );
    }

    if (status === 'error' || status === 'failed') {
      this.setError(agentTaskId, details || 'An error occurred');
    }
  }

  // The provisional result and the verifier's outcome update are broadcast by separate tasks, so the update can win the race. A provisional result (verification pending) that arrives after the same run was already resolved is stale: applying it would show "Verifying the outcome" with nothing left to clear it. A retry or resume moves the status back to processing first, so a genuinely new result still applies.
  private isLateProvisionalResult(agentTaskId: string, resultPayload: Record<string, unknown> | undefined): boolean {
    if (resultPayload?.verification_status !== 'pending') return false;
    const agent = this.getAgent(agentTaskId);
    return agent?.verificationStatus === 'resolved' && (agent.status === 'completed' || agent.status === 'failed');
  }

  private handleResult(agentTaskId: string, event: WSEvent) {
    if (this.isAgentCanceled(agentTaskId)) return;
    const resultPayload = (
      event.result_payload ?? event.payload
    ) as Record<string, unknown> | undefined;
    if (this.isLateProvisionalResult(agentTaskId, resultPayload)) return;
    const result = (event.result as string) || (resultPayload?.result as string) || '';
    const files = Array.isArray(resultPayload?.files)
      ? (resultPayload.files as StructuredFile[]).map(file => ({
          ...file,
          path: file.path || (file as StructuredFile & { full_path?: string }).full_path || '',
        })).filter(file => Boolean(file.path))
      : [];
    const error = event.error as string | undefined;
    this.updateModelUsed(agentTaskId, typeof event.model_used === 'string' ? event.model_used : undefined);
    const outcome =
      (event.outcome as string | undefined) ||
      (resultPayload?.outcome as string | undefined);
    const resultSeverity =
      (event.result_severity as ResultSeverity | undefined) ||
      deriveResultSeverity(error ? 'failed' : 'completed', outcome);
    const rootTaskId =
      (event.root_task_id as string) ||
      (resultPayload?.root_task_id as string);

    if (rootTaskId) {
      this.setRootTaskId(agentTaskId, rootTaskId);
    }
    this.recordChainIdentity(agentTaskId, rootTaskId, event.previous_task_id as string | undefined);

    const now = new Date().toISOString();
    const requiresClarification =
      event.requires_clarification === true ||
      event.needs_clarification === true;

    if (requiresClarification) {
      const clarificationPrompt =
        (event.clarification_question as string | undefined)?.trim() ||
        result ||
        error ||
        'Could you clarify your request?';

      const checkpoint: CheckpointData = {
        checkpoint_id: `clarification-${agentTaskId}-${Date.now()}`,
        prompt: clarificationPrompt,
        input_type: 'data',
        metadata: {
          source: 'clarification',
          retry_count: event.retry_count,
        },
      };

      this.updateAgent(agentTaskId, a => {
        a.result = clarificationPrompt;
        a.errorMessage = undefined;
        a.structuredFiles = files;
        a.timestamp = now;
      });

      this.showCheckpoint(agentTaskId, checkpoint);
      return;
    }

    const verificationStatus = (
      resultPayload?.verification_status === 'pending' || resultPayload?.verification_status === 'resolved'
        ? resultPayload.verification_status
        : undefined
    );

    if (verificationStatus === 'pending') {
      // Never show a failed or partial verdict while async verification is still pending; the verifier's outcome update is what settles the final status.
      this.setResult(agentTaskId, result, files);
      this.updateAgent(agentTaskId, a => {
        a.errorMessage = undefined;
        a.outcome = undefined;
        a.resultSeverity = 'neutral';
        a.verificationStatus = 'pending';
        a.suggestedFollowUps = undefined;
        a.timestamp = now;
      });
    } else if (error && result) {
      this.updateAgent(agentTaskId, a => {
        a.errorMessage = error;
        a.result = result;
        a.structuredFiles = files;
        a.status = 'failed';
        a.outcome = outcome;
        a.resultSeverity = resultSeverity;
        a.verificationStatus = verificationStatus;
        a.suggestedFollowUps = undefined;
        a.isStreaming = false;
        a.timestamp = now;
      });
    } else if (error) {
      this.setError(agentTaskId, error);
      this.updateAgent(agentTaskId, a => {
        a.outcome = outcome;
        a.resultSeverity = resultSeverity;
        a.verificationStatus = verificationStatus;
        a.timestamp = now;
      });
    } else {
      this.setResult(agentTaskId, result, files);
      this.updateAgent(agentTaskId, a => {
        a.outcome = outcome || a.outcome;
        a.resultSeverity = resultSeverity;
        a.verificationStatus = verificationStatus;
        a.suggestedFollowUps = readSuggestedFollowUps(resultPayload);
        a.timestamp = now;
      });
    }
  }

  private handleOutcomeUpdate(agentTaskId: string, event: WSEvent) {
    if (this.isAgentCanceled(agentTaskId)) return;
    const resultPayload = (
      event.result_payload ?? event.payload
    ) as Record<string, unknown> | undefined;
    const success = event.success as boolean | undefined;
    const outcome =
      (event.outcome as string | undefined) ||
      (resultPayload?.outcome as string | undefined);
    const resultSeverity = deriveResultSeverity(success === false ? 'failed' : 'completed', outcome);
    const result = event.result as string | undefined;
    const outcomeReason = event.outcome_reason as string | undefined;
    const files = Array.isArray(resultPayload?.files)
      ? (resultPayload.files as StructuredFile[]).map(file => ({
          ...file,
          path: file.path || (file as StructuredFile & { full_path?: string }).full_path || '',
        })).filter(file => Boolean(file.path))
      : undefined;

    this.updateAgent(agentTaskId, a => {
      a.outcome = outcome;
      a.resultSeverity = resultSeverity;
      a.verificationStatus = 'resolved';
      a.suggestedFollowUps = success === true ? readSuggestedFollowUps(resultPayload) : undefined;
      if (typeof result === 'string' && result.trim()) a.result = result;
      if (files) a.structuredFiles = files;
      if (success === false) {
        a.status = 'failed';
        a.errorMessage = outcomeReason?.trim()
          || (outcome === 'partial'
            ? 'Some requested work remains incomplete.'
            : 'The request could not be completed.');
      } else if (success === true) {
        a.status = 'completed';
        a.errorMessage = undefined;
      }
    });
  }

  private handleStreaming(agentTaskId: string, event: WSEvent) {
    if (this.isAgentCanceled(agentTaskId)) return;
    const partialResult = event.partial_result as string;
    if (partialResult) {
      this.appendStreamingResult(agentTaskId, partialResult);
    }
  }

  private handleStreamingComplete(agentTaskId: string, event: WSEvent) {
    if (this.isAgentCanceled(agentTaskId)) return;
    const finalResult =
      (event.final_result as string | undefined) ||
      (event.result as string | undefined) ||
      '';
    this.updateAgent(agentTaskId, a => {
      if (finalResult) {
        a.result = finalResult;
      }
      a.isStreaming = false;
      a.timestamp = new Date().toISOString();
    });
  }

  private handlePaused(agentTaskId: string, event: WSEvent) {
    const step = event.reason === 'connection_lost' ? 'Connection lost' : 'Paused';
    this.hideCheckpoint(agentTaskId);
    this.updateAgent(agentTaskId, a => {
      a.status = 'paused';
      a.isStreaming = false;
      a.currentStep = step;
      a.timestamp = new Date().toISOString();
    });
    this.updateProgressStep(agentTaskId, step, false, true);
  }

  private handleCanceled(agentTaskId: string) {
    if (this.isTransientWithoutDurableData(agentTaskId)) {
      this.removeAgent(agentTaskId);
      return;
    }
    this.hideApproval(agentTaskId);
    this.hideCheckpoint(agentTaskId);
    this.updateAgent(agentTaskId, a => {
      a.status = 'failed';
      a.isStreaming = false;
      a.isCanceling = false;
      a.isCanceled = true;
      a.cancellationError = undefined;
      a.currentStep = 'Canceled';
      a.errorMessage = undefined;
      a.timestamp = new Date().toISOString();
    });
    this.updateProgressStep(agentTaskId, 'Canceled', false, true);
  }

  private handleStepProgressUpdate(agentTaskId: string, event: WSEvent) {
    const status = event.status as string;
    const stepDesc = event.step_description as string;
    if (stepDesc) {
      const isActive = status === 'running' || status === 'started';
      const isComplete = status === 'completed';
      this.recordVisibleProgressUpdate(agentTaskId, stepDesc, isActive, isComplete);
    }
  }

  private handleDynamicStepAdded(agentTaskId: string, event: WSEvent) {
    const parsed = parseProgressEvent(event);
    const dynamicStep = event.step as { id: string; description: string };
    const step = dynamicStep?.description
      ? dynamicStep
      : parsed.progressStep
        ? { id: parsed.progressStep.id || `dynamic-${parsed.progressStep.step}`, description: parsed.progressStep.step }
        : undefined;
    if (parsed.timelineEntry) this.upsertTimelineEntry(agentTaskId, parsed.timelineEntry);
    this.setCurrentActivityPhase(agentTaskId, parsed.currentPhase);
    if (step) {
      this.recordVisibleProgressUpdate(agentTaskId, step.description, true, false);
    }
  }

  private handleDynamicStepUpdated(agentTaskId: string, event: WSEvent) {
    const status = event.status as string;
    const parsed = parseProgressEvent(event);
    if (parsed.timelineEntry) this.upsertTimelineEntry(agentTaskId, parsed.timelineEntry);
    this.setCurrentActivityPhase(agentTaskId, parsed.currentPhase);
    if (parsed.progressStep) {
      this.recordVisibleProgressUpdate(
        agentTaskId,
        parsed.progressStep.step,
        status === 'running' || status === 'started',
        status === 'completed',
      );
    }
    if (status === 'running' || status === 'started') {
      this.updateStatus(agentTaskId, 'processing');
    }
  }

  private handleAgentProgress(agentTaskId: string, event: WSEvent) {
    const parsed = parseProgressEvent(event);
    if (parsed.timelineEntry) this.upsertTimelineEntry(agentTaskId, parsed.timelineEntry);
    this.setCurrentActivityPhase(agentTaskId, parsed.currentPhase);
    const step = parsed.progressStep?.step;
    const status = event.status as string | undefined;
    if (step) {
      // While a question is open and unanswered this event is the tool heartbeat. Marking its step active would move the task out of "waiting for your answer" and replace the step the question is waiting on.
      const agent = this.getAgent(agentTaskId);
      const questionIsOpen = agent?.status === 'awaitingInput'
        && Boolean(agent.currentCheckpoint)
        && !agent.isCheckpointResumePending;
      const isActive = !questionIsOpen && (!status || status === 'started' || status === 'in_progress');
      const isComplete = status === 'completed';

      // Heartbeat messages contain a changing token count (e.g. "Reasoning… (~355 tokens)").
      // Normalize to a stable key so updateProgressStep matches the existing entry
      // instead of creating a duplicate for every heartbeat.
      const heartbeatPrefix = step.match(/^(.+?)\s*\(~\d+ tokens?\)$/);
      const normalizedStep = heartbeatPrefix ? heartbeatPrefix[1].trimEnd() : step;
      const isHeartbeat = !!heartbeatPrefix;

      this.recordVisibleProgressUpdate(agentTaskId, normalizedStep, isActive, isComplete);

      if (!parsed.timelineEntry && !isHeartbeat) {
        const entryType = isComplete ? 'tool_complete' : 'step';
        this.upsertTimelineEntry(agentTaskId, {
          type: entryType, timestamp: new Date().toISOString(), content: step,
        });
      }

    }

    const thinking = event.thinking as string | undefined;
    const thinkingComplete = event.thinking_complete as boolean | undefined;
    const thinkingIteration = event.thinking_iteration as number | undefined;
    if (thinking !== undefined || thinkingComplete !== undefined) {
      this.updateAgent(agentTaskId, a => {
        if (thinking !== undefined) a.thinking = thinking;
        if (thinkingComplete !== undefined) a.thinkingComplete = thinkingComplete;

        if (thinking !== undefined && thinkingIteration !== undefined) {
          const matchIdx = a.thinkingSegments.findIndex(s => s.iteration === thinkingIteration);
          const matched = matchIdx >= 0 ? a.thinkingSegments[matchIdx] : undefined;
          // A run resumed after a checkpoint restarts its step counter; a finished pass with different text is a new pass, not an update.
          const isRestartedIteration = Boolean(matched?.isComplete && matched.text !== thinking);
          const idx = isRestartedIteration ? -1 : matchIdx;
          const segment: ThinkingSegment = {
            iteration: isRestartedIteration
              ? Math.max(...a.thinkingSegments.map(s => s.iteration)) + 1
              : thinkingIteration,
            text: thinking,
            isComplete: thinkingComplete ?? false,
            recordedAt: matched && !isRestartedIteration
              ? matched.recordedAt
              : typeof event.timestamp === 'string' ? event.timestamp : new Date().toISOString(),
          };
          if (idx >= 0) {
            a.thinkingSegments[idx] = segment;
          } else {
            a.thinkingSegments.push(segment);
            a.executionTimeline.push({
              type: 'thinking', timestamp: new Date().toISOString(),
              content: thinking, iteration: segment.iteration,
            });
          }
        }
      });
    }
  }

  private handleStepDetail(agentTaskId: string, event: WSEvent) {
    const parsed = parseProgressEvent(event);
    if (parsed.timelineEntry) {
      // The backend gave up waiting, so the card asking for an answer no longer has anything to answer.
      const timedOutRequestId = timedOutInteractionId(parsed.timelineEntry);
      if (timedOutRequestId) this.removeApproval(agentTaskId, timedOutRequestId);
      // A request settled in another window (approved, denied, or answered there) must leave this window too, or its card stays up and blocks the run from here until the task ends.
      const settledRequestId = settledInteractionId(parsed.timelineEntry);
      if (settledRequestId && settledRequestId !== timedOutRequestId) {
        this.removeApproval(agentTaskId, settledRequestId);
        this.settleAnsweredCheckpoint(agentTaskId, settledRequestId);
      }
      this.upsertTimelineEntry(agentTaskId, parsed.timelineEntry);
      this.setCurrentActivityPhase(agentTaskId, parsed.currentPhase);
      return;
    }
    const rawEntry = event.entry as Partial<StepDetailEntry> | undefined;
    if (!rawEntry) return;

    const id = rawEntry.id || `${rawEntry.detail_kind || 'detail'}-${Date.now()}`;
    const timestamp = rawEntry.timestamp || new Date().toISOString();
    const summary = rawEntry.summary || rawEntry.content || 'Execution detail';
    const body = rawEntry.body || rawEntry.content || summary;
    const detail: StepDetailEntry = {
      id,
      type: rawEntry.type,
      timestamp,
      content: rawEntry.content || summary,
      step_id: rawEntry.step_id,
      correlation_id: rawEntry.correlation_id || rawEntry.step_id || id,
      detail_kind: rawEntry.detail_kind || rawEntry.type || 'step_note',
      summary,
      body,
      metadata: rawEntry.metadata,
      streaming: rawEntry.streaming,
    };

    this.upsertStepDetail(agentTaskId, detail, event.delta as string | undefined);
  }

  private handleCheckpointRequest(storeAgentTaskId: string, sessionAgentTaskId: string, event: WSEvent) {
    const checkpoint = normalizeCheckpointPayload(sessionAgentTaskId, event);
    if (checkpoint) {
      this.showCheckpoint(storeAgentTaskId, checkpoint);
    }
  }

  private handleApprovalRequest(agentTaskId: string, approvalAgentTaskId: string, event: WSEvent) {
    const approval = {
      approval_id: event.approval_id as string,
      agent_task_id: approvalAgentTaskId,
      command: event.command as string,
      reason: event.reason as string,
      risk_level: event.risk_level as 'low' | 'medium' | 'high' | 'critical',
      generalized_pattern: event.generalized_pattern as string | undefined,
      risk_metadata: event.risk_metadata as Record<string, unknown> | undefined,
      script_content: event.script_content as string | undefined,
      execution_type: event.execution_type as
        | 'shell'
        | 'applescript'
        | 'mcp_connection_setup'
        | 'browser_sensitive_fill'
        | 'provider_permission'
        | 'command_input'
        | 'settings_change'
        | undefined,
      settings_change: event.settings_change as SettingsChangeApprovalMetadata | undefined,
      browser_metadata: event.browser_metadata as Record<string, unknown> | undefined,
      provider_permission: event.provider_permission as ProviderPermissionApprovalMetadata | undefined,
      command_input: event.command_input as CommandInputMetadata | undefined,
      revision: event.revision as number | undefined,
      ...approvalExplanationFromContext(event.context),
      ...responseTimeLimitFromContext(event.context),
    };
    const waitingMessage = approval.execution_type === 'command_input'
      ? 'Waiting for your input'
      : 'Waiting for your approval';
    this.showApproval(agentTaskId, approval);
    this.updateProgressStep(agentTaskId, waitingMessage, true, false);
    this.updateStep(agentTaskId, waitingMessage);
  }

  private handleTokenConnectRequest(agentTaskId: string, event: WSEvent) {
    const requestId = typeof event.request_id === 'string' ? event.request_id : '';
    const serverUrl = typeof event.server_url === 'string' ? event.server_url : '';
    if (!requestId || !serverUrl) return;
    const host = typeof event.host === 'string' && event.host.trim()
      ? event.host.trim()
      : hostFromUrl(serverUrl);
    const rawName = typeof event.friendly_name === 'string' ? event.friendly_name.trim() : '';
    const rawDescription = typeof event.description === 'string' ? event.description.trim() : '';
    const existingNames = Array.isArray(event.existing_names)
      ? event.existing_names.filter((name): name is string => typeof name === 'string')
      : [];
    const alreadyConnectedAs = typeof event.already_connected_as === 'string' && event.already_connected_as.trim()
      ? event.already_connected_as.trim()
      : undefined;
    this.showTokenConnect(agentTaskId, {
      requestId,
      serverUrl,
      host,
      friendlyName: rawName || host,
      description: rawDescription || undefined,
      existingNames,
      alreadyConnectedAs,
    });
    this.updateProgressStep(agentTaskId, 'Waiting for the connection token', true, false);
    this.updateStep(agentTaskId, 'Waiting for the connection token');
  }

  private handleTokenConnectCancel(agentTaskId: string, event: WSEvent) {
    const requestId = typeof event.request_id === 'string' ? event.request_id : undefined;
    this.hideTokenConnect(agentTaskId, requestId);
  }
}

function hostFromUrl(serverUrl: string): string {
  try {
    return new URL(serverUrl).hostname || serverUrl;
  } catch {
    return serverUrl;
  }
}
