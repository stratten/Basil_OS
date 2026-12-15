import { useEffect, useState } from 'react';
import type { DisplayableAgentTask, StepDetailEntry } from '../../types';
import { plainMarkdownText } from '@shared/text/plainMarkdownText';
import MarkdownRenderer from '../MarkdownRenderer';
import ReasoningModelPicker from '../../../../shared/inputs/ReasoningModelPicker';
import { ContinueCircleIcon, ReportCircleIcon, RetryCircleIcon, WorkLogCircleIcon } from '../../../../shared/windowChrome/CircleControlIcons';
import { getReasoningModels, sendConnectionAction, type ConnectionActionKind, type ReasoningModel } from '../../services/api';
import { reportProblem, showDiagnosticLogs } from '../../services/bridge';
import { DecisionButton } from '../interaction/DecisionButton';
import { userInteractionsFromTimeline } from '../interaction/userInteractions';
import { normalizeProgressStepText } from '../result/progressStepText';
import { ProgressStepsSection, type ActivityStatusDisplay } from '../result/ExecutionTimeline';
import { statusToneOfPhase, type RunPhase } from './runPhase';
import { useAgentWait, type AgentWait } from '../../store/agentWaits';
import { useConnectionState, type ConnectionState } from '../../store/connectionStates';
import {
  activitySignature,
  formatClockTime,
  formatLastResultNotice,
  formatQuietNotice,
  useLastResultAgeSeconds,
  useQuietSeconds,
} from './quietActivity';

interface RunStatusCardProps {
  agentTask: DisplayableAgentTask;
  phase: RunPhase;
  /** When true the activity trail lives in this card; otherwise the finished-turn Activity row owns it. */
  showTrail: boolean;
  selectedDetailId?: string | null;
  onSelectDetail?: (detail: StepDetailEntry, isLatest: boolean) => void;
  hasUnreadLiveContent: boolean;
  onJumpToLatestContent: () => void;
  onRetry: (modelId?: string) => void;
  onContinue: () => void;
}

const VERIFYING_NOTE = 'Checking the response against your request. The result is provisional until this finishes.';
const CANCELED_NOTE = 'This run was canceled before it finished. Nothing more will happen unless you run it again.';
const UNEXPLAINED_FAILURE_NOTE = 'The run ended without completing and did not report a reason.';

function useElapsedSeconds(active: boolean, resetKey: string): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (!active) return undefined;
    const startedAt = Date.now();
    const interval = setInterval(() => setSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => clearInterval(interval);
  }, [active, resetKey]);
  return seconds;
}

function firstMeaningfulLine(text: string | undefined): string {
  return plainMarkdownText(text ?? '')
    .split('\n')
    .map(line => line.trim())
    .find(Boolean) ?? '';
}

function collapsedPlainText(text: string | undefined): string {
  return plainMarkdownText(text ?? '').replace(/\s+/g, ' ').trim();
}

/** A partial run's error text is often the same message the Result section already shows; repeating it in the card adds nothing. */
export function reasonRepeatsResult(errorMessage: string | undefined, result: string | undefined): boolean {
  const reason = collapsedPlainText(errorMessage);
  const shown = collapsedPlainText(result);
  if (!reason || !shown) return false;
  return reason === shown || shown.includes(reason) || reason.includes(shown);
}

const PROBLEM_DETAIL_LIMIT = 500;

/** The short failure text sent with a problem report, or undefined when the run reported none. */
export function problemDetailFor(agentTask: DisplayableAgentTask): string | undefined {
  const text = collapsedPlainText(agentTask.errorMessage);
  return text ? text.slice(0, PROBLEM_DETAIL_LIMIT) : undefined;
}

function reasonFor(agentTask: DisplayableAgentTask, phase: RunPhase): string {
  if (phase.kind === 'canceled') return CANCELED_NOTE;
  if (phase.kind === 'verifying') return VERIFYING_NOTE;
  if (phase.kind === 'settled' && phase.outcome !== 'success') {
    if (reasonRepeatsResult(agentTask.errorMessage, agentTask.result)) return '';
    return agentTask.errorMessage?.trim() || UNEXPLAINED_FAILURE_NOTE;
  }
  return '';
}

/** What lets a reader tell a patient run from a stuck one: an intentional wait, live connection trouble, and how long since a tool last returned. */
export interface RunLiveness {
  wait?: AgentWait;
  connection?: ConnectionState;
  connectionLost?: boolean;
  nowMs?: number;
  lastResultAgeSeconds?: number | null;
}

function formatCompactDuration(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  const rem = whole % 60;
  return rem === 0 ? `${minutes}m` : `${minutes}m ${String(rem).padStart(2, '0')}s`;
}

function joinDetail(parts: Array<string | undefined>): string | undefined {
  const present = parts.filter((part): part is string => Boolean(part));
  return present.length > 0 ? present.join(' · ') : undefined;
}

export function statusFor(
  agentTask: DisplayableAgentTask,
  phase: RunPhase,
  elapsedSeconds: number,
  quietSeconds = 0,
  liveness: RunLiveness = {},
): ActivityStatusDisplay {
  const fallbackSummary = agentTask.currentStep ? normalizeProgressStepText(agentTask.currentStep) : undefined;
  const quietNotice = quietSeconds > 0 ? formatQuietNotice(quietSeconds) : undefined;
  const lastResultNotice = formatLastResultNotice(liveness.lastResultAgeSeconds ?? null);
  const nowMs = liveness.nowMs ?? Date.now();
  switch (phase.kind) {
    case 'working': {
      if (liveness.connection) {
        const conn = liveness.connection;
        if (conn.state === 'reconnecting') {
          const retryIn = conn.nextRetryAtMs !== null ? Math.max(0, (conn.nextRetryAtMs - nowMs) / 1000) : null;
          const deadlineIn = conn.deadlineAtMs !== null ? Math.max(0, (conn.deadlineAtMs - nowMs) / 1000) : null;
          const retryPart = retryIn !== null && retryIn > 0
            ? `Retrying in ${formatCompactDuration(retryIn)}`
            : 'Retrying now…';
          const deadlinePart = deadlineIn !== null && deadlineIn > 0
            ? (conn.fallbackModelLabel
              ? `switching to ${conn.fallbackModelLabel} in ${formatCompactDuration(deadlineIn)}`
              : `pauses in ${formatCompactDuration(deadlineIn)}`)
            : undefined;
          return {
            tone: 'attention',
            label: 'Connection lost',
            detail: joinDetail([retryPart, deadlinePart]),
            summary: conn.fallbackModelLabel
              ? `Retrying before switching to ${conn.fallbackModelLabel}`
              : 'Waiting for the network to come back',
            fallbackSummary,
          };
        }
        const silentFor = Math.max(0, Math.floor((nowMs - conn.startedAtMs) / 1000));
        return {
          tone: 'attention',
          label: conn.modelLabel ? `Waiting on ${conn.modelLabel}` : 'Waiting on model',
          detail: silentFor > 0 ? `No response for ${formatCompactDuration(silentFor)}` : undefined,
          summary: 'Still waiting for a response',
          fallbackSummary,
        };
      }
      if (liveness.wait) {
        // The run chose to wait, so a silent strip is expected; it says what for, when it looks again, and that the last result is not new.
        const reason = liveness.wait.reason.trim().replace(/\.$/, '');
        return {
          tone: statusToneOfPhase(phase),
          label: 'Waiting',
          detail: joinDetail([`next check at ${formatClockTime(liveness.wait.resumeAtMs)}`, lastResultNotice]),
          summary: reason ? `Waiting for ${reason}` : 'Waiting before checking again',
          fallbackSummary,
        };
      }
      return { tone: statusToneOfPhase(phase), label: phase.label, detail: joinDetail([quietNotice, lastResultNotice]), fallbackSummary };
    }
    case 'verifying':
      return {
        tone: statusToneOfPhase(phase),
        label: phase.label,
        detail: quietNotice ? `${elapsedSeconds}s · ${quietNotice}` : `${elapsedSeconds}s`,
        fallbackSummary,
      };
    case 'paused':
      if (liveness.connectionLost) {
        return {
          tone: 'attention',
          label: 'Connection lost',
          summary: 'Progress saved · resume or switch models below',
          fallbackSummary,
        };
      }
      return { tone: statusToneOfPhase(phase), label: phase.label, fallbackSummary };
    case 'awaiting':
      return { tone: statusToneOfPhase(phase), label: phase.label, fallbackSummary };
    case 'canceled':
      return { tone: statusToneOfPhase(phase), label: phase.label, summary: 'Stopped before finishing' };
    default:
      return {
        tone: statusToneOfPhase(phase),
        label: phase.label,
        summary: reasonRepeatsResult(agentTask.errorMessage, agentTask.result)
          ? 'Details above'
          : firstMeaningfulLine(agentTask.errorMessage) || 'No reason was reported',
      };
  }
}

/** The model a retry will use. It is held in the card so the Retry icon and the picker beside it in the header row share it. Models load only while recovery is on offer. */
function useRetryModel(agentTask: DisplayableAgentTask, enabled: boolean) {
  const [models, setModels] = useState<ReasoningModel[]>([]);
  const [modelId, setModelId] = useState<string | undefined>(
    agentTask.selectedModelId ?? agentTask.originalModelId,
  );

  useEffect(() => {
    if (!enabled) return undefined;
    let canceled = false;
    getReasoningModels()
      .then(data => {
        if (canceled) return;
        setModels(data.models);
        setModelId(current => current ?? data.current_model);
      })
      .catch(error => console.error('[RunStatusCard] Failed to load models:', error));
    return () => {
      canceled = true;
    };
  }, [enabled]);

  return { models, modelId, setModelId };
}

/** The retry model picker, compact enough to share the bar's single row. It sits just left of Retry, because it chooses the model that Retry will use. */
function RetryModelPicker({
  models,
  modelId,
  onModelChange,
}: {
  models: ReasoningModel[];
  modelId: string | undefined;
  onModelChange: (modelId: string | undefined) => void;
}) {
  return (
    <div className="run-status-picker">
      <ReasoningModelPicker
        models={models}
        selectedModelId={modelId}
        disabled={false}
        onModelChange={onModelChange}
        ariaLabel="Retry model"
        placeholder="Model"
      />
    </div>
  );
}

/** The retry model picker, then Continue, Retry, Show logs and Report a problem as the bordered icon buttons that the approval and run-control rows use. They sit in the bar's header row so the bar stays one row tall, and the tooltip on each icon names the action. */
function RecoveryActions({
  agentTask,
  isCanceled,
  models,
  modelId,
  onModelChange,
  onRetry,
  onContinue,
}: {
  agentTask: DisplayableAgentTask;
  isCanceled: boolean;
  models: ReasoningModel[];
  modelId: string | undefined;
  onModelChange: (modelId: string | undefined) => void;
  onRetry: (modelId?: string) => void;
  onContinue: () => void;
}) {
  const problemDetail = problemDetailFor(agentTask);

  return (
    <div className="run-status-recovery" role="group" aria-label="Recovery actions">
      {agentTask.checkpointAvailable && (
        <DecisionButton tone="neutral" icon={<ContinueCircleIcon />} label="Continue" title="pick up from where it stopped" onClick={onContinue} />
      )}
      <RetryModelPicker models={models} modelId={modelId} onModelChange={onModelChange} />
      <DecisionButton
        tone="neutral"
        className="run-status-retry"
        icon={<RetryCircleIcon />}
        label={isCanceled ? 'Run again' : 'Retry'}
        title="run this turn again"
        onClick={() => onRetry(modelId)}
      />
      {isCanceled ? null : (
        <>
          <DecisionButton tone="neutral" icon={<WorkLogCircleIcon />} label="Show logs" title="open the diagnostic logs for this run" onClick={() => showDiagnosticLogs(problemDetail)} />
          <DecisionButton tone="neutral" icon={<ReportCircleIcon />} label="Report a problem" title="send details about this run" onClick={() => reportProblem(problemDetail)} />
        </>
      )}
    </div>
  );
}

function useLiveClockMs(active: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNowMs(Date.now());
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [active]);
  return nowMs;
}

/** Escape hatches while a cloud model stream is silent or reconnecting, so the user never has to wait passively. */
function ConnectionActions({
  agentTaskId,
  connection,
}: {
  agentTaskId: string;
  connection: ConnectionState;
}) {
  const [pending, setPending] = useState<ConnectionActionKind | null>(null);
  const hasFallback = connection.state === 'reconnecting' && Boolean(connection.fallbackModelLabel);

  async function runAction(action: ConnectionActionKind) {
    if (pending) return;
    setPending(action);
    try {
      await sendConnectionAction(agentTaskId, action);
    } catch (error) {
      console.warn('[RunStatusCard] Connection action failed:', error);
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="run-status-connection-actions" role="group" aria-label="Connection actions">
      <button
        type="button"
        className="run-status-connection-btn run-status-connection-btn--primary"
        disabled={pending !== null}
        onClick={() => void runAction('retry_now')}
      >
        {pending === 'retry_now' ? 'Retrying…' : 'Retry now'}
      </button>
      {hasFallback ? (
        <>
          <button
            type="button"
            className="run-status-connection-btn"
            disabled={pending !== null}
            title={`Switch immediately to ${connection.fallbackModelLabel}`}
            onClick={() => void runAction('switch_fallback_now')}
          >
            {pending === 'switch_fallback_now' ? 'Switching…' : 'Switch now'}
          </button>
          <button
            type="button"
            className="run-status-connection-btn"
            disabled={pending !== null}
            title="Pause here until the network returns instead of switching models"
            onClick={() => void runAction('dont_switch_pause')}
          >
            {pending === 'dont_switch_pause' ? 'Pausing…' : "Don't switch"}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="run-status-connection-btn"
          disabled={pending !== null}
          title="Save progress and pause until you resume"
          onClick={() => void runAction('pause_now')}
        >
          {pending === 'pause_now' ? 'Pausing…' : 'Pause now'}
        </button>
      )}
    </div>
  );
}

export function RunStatusCard({
  agentTask,
  phase,
  showTrail,
  selectedDetailId,
  onSelectDetail,
  hasUnreadLiveContent,
  onJumpToLatestContent,
  onRetry,
  onContinue,
}: RunStatusCardProps) {
  const elapsedSeconds = useElapsedSeconds(phase.kind === 'verifying', agentTask.agentTaskId);
  const quietSeconds = useQuietSeconds(phase.isBusy, activitySignature(agentTask));
  const wait = useAgentWait(phase.kind === 'working' ? agentTask.agentTaskId : undefined);
  const connection = useConnectionState(phase.kind === 'working' ? agentTask.agentTaskId : undefined);
  const nowMs = useLiveClockMs(Boolean(connection));
  const connectionLost = phase.kind === 'paused'
    && userInteractionsFromTimeline(agentTask.executionTimeline)
      .some(interaction => interaction.kind === 'connection_lost' && interaction.status === 'waiting');
  const lastResultAgeSeconds = useLastResultAgeSeconds(phase.kind === 'working', agentTask.executionTimeline);
  const status = statusFor(agentTask, phase, elapsedSeconds, quietSeconds, {
    wait,
    connection,
    connectionLost,
    nowMs,
    lastResultAgeSeconds,
  });
  const reason = reasonFor(agentTask, phase);
  const showRecovery = phase.offersRecovery && !agentTask.isStreaming;
  const retryModel = useRetryModel(agentTask, showRecovery);
  const showReasonAsMarkdown = phase.kind === 'settled';

  // The reason stays visible under the bar, so a stopped run never hides why it stopped. The recovery actions sit in the bar's own row.
  const footer = reason ? (
    showReasonAsMarkdown ? (
      <div className="run-status-reason error-markdown">
        <MarkdownRenderer content={reason} />
      </div>
    ) : (
      <p className="run-status-note">{reason}</p>
    )
  ) : undefined;

  const statusActions = connection ? (
    <ConnectionActions agentTaskId={agentTask.agentTaskId} connection={connection} />
  ) : showRecovery ? (
    <RecoveryActions
      agentTask={agentTask}
      isCanceled={phase.kind === 'canceled'}
      models={retryModel.models}
      modelId={retryModel.modelId}
      onModelChange={retryModel.setModelId}
      onRetry={onRetry}
      onContinue={onContinue}
    />
  ) : undefined;

  return (
    <ProgressStepsSection
      presentation="dock"
      steps={agentTask.progressSteps}
      timeline={agentTask.executionTimeline}
      stepDetails={agentTask.stepDetails}
      selectedDetailId={selectedDetailId}
      onSelectDetail={onSelectDetail}
      isProcessing={phase.isBusy}
      hasUnreadLiveContent={hasUnreadLiveContent}
      onJumpToLatestContent={onJumpToLatestContent}
      status={status}
      statusFooter={footer}
      statusActions={statusActions}
      showTrail={showTrail}
    />
  );
}
