import type {
  AgentStatus,
  AgentTaskDetail,
  AgentTaskHistoryItem,
  DisplayableAgentTask,
} from '../../types';
import { normalizePersistedThinkingSegments } from '../../types';
import { parseAgentTaskPresentationSummaryForTask } from '../../artifacts/artifactContract';
import { detailsFromTimeline } from '../../store/agentStore';
import { plainMarkdownText } from '../../../../shared/text/plainMarkdownText';

export function mapBackendStatus(status: string): AgentStatus {
  switch (status) {
    case 'routing':
    case 'processing':
    case 'capturing':
    case 'completed':
    case 'failed':
      return status;
    case 'awaiting_user_input':
      return 'awaitingInput';
    case 'paused':
      return 'paused';
    case 'canceled':
      // AgentStatus has no canceled member; mapDetailToDisplayable carries the distinction in isCanceled.
      return 'failed';
    default:
      return 'completed';
  }
}

export function mapDetailToDisplayable(detail: AgentTaskDetail): DisplayableAgentTask {
  if (detail.follow_ups && detail.follow_ups.length > 0) {
    const mostRecent = detail.follow_ups[detail.follow_ups.length - 1];
    const historyItems: AgentTaskHistoryItem[] = [
      {
        id: detail.id,
        agentTaskText: detail.original_prompt,
        displayPromptMarkdown: detail.display_prompt_markdown,
        originType: detail.origin_type,
        originId: detail.origin_id,
        result: detail.result_message || '',
        files: detail.files || [],
        reference_paths: detail.reference_paths || [],
        connection_references: detail.connection_references,
        timestamp: detail.timestamp,
        thinkingSegments: normalizePersistedThinkingSegments(detail.thinking_history),
        executionTimeline: detail.execution_timeline,
        timelineComplete: detail.timeline_complete,
        // A lean timeline has no steps to detail yet; the card builds them from the full timeline once the reader opens its activity.
        stepDetails: detail.execution_timeline && detail.timeline_complete !== false ? detailsFromTimeline(detail.execution_timeline) : [],
        errorMessage: detail.verification_status === 'pending' ? undefined : detail.error_message,
        outcome: detail.verification_status === 'pending' ? undefined : detail.outcome,
        resultSeverity: detail.verification_status === 'pending' ? 'neutral' : detail.result_severity,
        verificationStatus: detail.verification_status === 'pending'
          ? 'pending'
          : detail.verification_status === 'resolved'
            ? 'resolved'
            : undefined,
        status: detail.verification_status === 'pending' && detail.status === 'failed'
          ? 'completed'
          : mapBackendStatus(detail.status),
        modelUsed: detail.model_used ?? detail.model_id,
      },
      ...detail.follow_ups.slice(0, -1).map((fu): AgentTaskHistoryItem => ({
        id: fu.id,
        agentTaskText: fu.original_prompt,
        displayPromptMarkdown: fu.display_prompt_markdown,
        originType: fu.origin_type,
        originId: fu.origin_id,
        result: fu.result_message || '',
        files: fu.files || [],
        reference_paths: fu.reference_paths || [],
        connection_references: fu.connection_references,
        timestamp: fu.timestamp,
        thinkingSegments: normalizePersistedThinkingSegments(fu.thinking_history),
        executionTimeline: fu.execution_timeline,
        timelineComplete: fu.timeline_complete,
        stepDetails: fu.execution_timeline && fu.timeline_complete !== false ? detailsFromTimeline(fu.execution_timeline) : [],
        errorMessage: fu.verification_status === 'pending' ? undefined : fu.error_message,
        outcome: fu.verification_status === 'pending' ? undefined : fu.outcome,
        resultSeverity: fu.verification_status === 'pending' ? 'neutral' : fu.result_severity,
        verificationStatus: fu.verification_status === 'pending'
          ? 'pending'
          : fu.verification_status === 'resolved'
            ? 'resolved'
            : undefined,
        status: fu.verification_status === 'pending' && fu.status === 'failed'
          ? 'completed'
          : mapBackendStatus(fu.status),
        modelUsed: fu.model_used ?? fu.model_id,
      })),
    ];

    const mostRecentVerificationStatus = (
      mostRecent.verification_status === 'pending' || mostRecent.verification_status === 'resolved'
        ? mostRecent.verification_status
        : undefined
    );
    const isMostRecentPending = mostRecentVerificationStatus === 'pending' && mostRecent.status !== 'canceled';
    const rawStatus = mapBackendStatus(mostRecent.status);
    const status = isMostRecentPending && rawStatus === 'failed' ? 'completed' : rawStatus;
    const isTerminal = status === 'completed' || status === 'failed';
    const presentationSummary = parseAgentTaskPresentationSummaryForTask(
      mostRecent.id,
      mostRecent.agent_task_presentation_summary,
    );
    const parentPresentationSummary = parseAgentTaskPresentationSummaryForTask(
      detail.id,
      detail.agent_task_presentation_summary,
    );
    return {
      agentTaskId: mostRecent.id,
      rootTaskId: mostRecent.root_task_id || detail.root_task_id || detail.id,
      previousTaskId: mostRecent.previous_task_id,
      currentTurnTaskId: mostRecent.id,
      timestamp: mostRecent.timestamp,
      originType: detail.origin_type,
      originId: detail.origin_id,
      currentTurnOriginType: mostRecent.origin_type,
      currentTurnOriginId: mostRecent.origin_id,
      originalPrompt: mostRecent.original_prompt,
      displayPromptMarkdown: mostRecent.display_prompt_markdown || mostRecent.original_prompt || '',
      taskTitle: detail.title,
      status,
      result: isTerminal ? (mostRecent.result_message || '') : '',
      isCanceled: mostRecent.status === 'canceled',
      errorMessage: !isMostRecentPending && status === 'failed' && mostRecent.status !== 'canceled'
        ? (mostRecent.error_message || mostRecent.result_message || 'Task failed')
        : undefined,
      outcome: isMostRecentPending ? undefined : mostRecent.outcome,
      suggestedFollowUps: !isMostRecentPending && mostRecent.outcome === 'success' ? mostRecent.suggested_follow_ups : undefined,
      resultSeverity: isMostRecentPending ? 'neutral' : mostRecent.result_severity,
      verificationStatus: mostRecentVerificationStatus,
      presentationSummary,
      delegatedProviderReportCards: parentPresentationSummary?.delegatedProviderReportCards
        ?? presentationSummary?.delegatedProviderReportCards
        ?? [],
      structuredFiles: mostRecent.files || [],
      referencePaths: mostRecent.reference_paths || [],
      connectionReferences: mostRecent.connection_references,
      agentTaskHistory: historyItems,
      progressSteps: [],
      executionTimeline: mostRecent.execution_timeline || [],
      stepDetails: detailsFromTimeline(mostRecent.execution_timeline || []),
      showWorkflowPlan: false,
      isStreaming: false,
      checkpointAvailable: false,
      thinkingSegments: normalizePersistedThinkingSegments(mostRecent.thinking_history),
      originalModelId: mostRecent.model_id,
      modelUsed: mostRecent.model_used,
    };
  }

  const detailVerificationStatus = (
    detail.verification_status === 'pending' || detail.verification_status === 'resolved'
      ? detail.verification_status
      : undefined
  );
  const isDetailPending = detailVerificationStatus === 'pending' && detail.status !== 'canceled';
  const rawStatus = mapBackendStatus(detail.status);
  const status = isDetailPending && rawStatus === 'failed' ? 'completed' : rawStatus;
  const isTerminal = status === 'completed' || status === 'failed';
  const presentationSummary = parseAgentTaskPresentationSummaryForTask(
    detail.id,
    detail.agent_task_presentation_summary,
  );
  return {
    agentTaskId: detail.id,
    rootTaskId: detail.root_task_id || detail.id,
    previousTaskId: detail.previous_task_id,
    currentTurnTaskId: detail.id,
    timestamp: detail.timestamp,
    originType: detail.origin_type,
    originId: detail.origin_id,
    originalPrompt: detail.original_prompt,
    displayPromptMarkdown: detail.display_prompt_markdown,
    taskTitle: detail.title,
    status,
    result: isTerminal ? (detail.result_message || '') : '',
    isCanceled: detail.status === 'canceled',
    errorMessage: !isDetailPending && status === 'failed' && detail.status !== 'canceled'
      ? (detail.error_message || detail.result_message || 'Task failed')
      : undefined,
    outcome: isDetailPending ? undefined : detail.outcome,
    suggestedFollowUps: !isDetailPending && detail.outcome === 'success' ? detail.suggested_follow_ups : undefined,
    resultSeverity: isDetailPending ? 'neutral' : detail.result_severity,
    verificationStatus: detailVerificationStatus,
    presentationSummary,
    delegatedProviderReportCards: presentationSummary?.delegatedProviderReportCards ?? [],
    structuredFiles: detail.files || [],
    referencePaths: detail.reference_paths || [],
    connectionReferences: detail.connection_references,
    agentTaskHistory: [],
    progressSteps: [],
    executionTimeline: detail.execution_timeline || [],
    stepDetails: detailsFromTimeline(detail.execution_timeline || []),
    showWorkflowPlan: false,
    isStreaming: false,
    checkpointAvailable: false,
    thinkingSegments: normalizePersistedThinkingSegments(detail.thinking_history),
    originalModelId: detail.model_id,
    modelUsed: detail.model_used,
  };
}

export function truncateTitle(text: string, max = 40): string {
  if (text.length <= max) return text;
  return text.substring(0, max) + '...';
}

export function plainSidebarText(markdown: string): string {
  return plainMarkdownText(markdown);
}

export function stripStepMarkers(preview: string): string {
  return preview
    .split('\n')
    .filter(line => {
      const t = line.trim();
      return !t.startsWith('STEP_START:') && !t.startsWith('STEP_COMPLETE:') && !t.startsWith('FAIL_NOTE:');
    })
    .join('\n')
    .trim();
}
