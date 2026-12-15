import type { TimelineEntry } from '../../types';
import {
  interactionAskerLabel,
  interactionPlacedAt,
  userInteractionsFromTimeline,
  type UserInteraction,
} from '../interaction/userInteractions';
import { timelineEntryTime } from './timelineEntryTime';

export type AgentRunStageKind = 'phase' | 'tool' | 'artifact' | 'interaction' | 'outcome';
export type AgentRunStageState = 'active' | 'completed' | 'failed' | 'waiting' | 'recorded';

export interface AgentRunStage {
  id: string;
  kind: AgentRunStageKind;
  label: string;
  state: AgentRunStageState;
  startedAt: string;
  completedAt?: string;
  artifactId?: string;
  phase?: string;
  interaction?: UserInteraction;
}

function interactionStageState(interaction: UserInteraction): AgentRunStageState {
  if (interaction.status === 'waiting') return 'waiting';
  if (interaction.status === 'unrecorded') return 'recorded';
  return 'completed';
}

export interface AgentRunPresentation {
  stages: AgentRunStage[];
  terminalState: 'active' | 'completed' | 'failed';
  stoppedByUser?: boolean;
}

type IndexedTimelineEntry = {
  entry: TimelineEntry;
  index: number;
};

function timelineStatus(entry: TimelineEntry): string | undefined {
  const metadataStatus = entry.metadata?.progress_status ?? entry.metadata?.status;
  return typeof metadataStatus === 'string' && metadataStatus.trim() ? metadataStatus.trim().toLowerCase() : undefined;
}

function stageState(status: string | undefined, fallback: AgentRunStageState): AgentRunStageState {
  if (status === 'completed') return 'completed';
  if (status === 'failed' || status === 'error' || status === 'canceled') return 'failed';
  if (status === 'waiting_user_input' || status === 'blocked') return 'waiting';
  if (status === 'started' || status === 'running' || status === 'in_progress') return 'active';
  return fallback;
}

function userFacingLabel(entry: TimelineEntry, fallback: string): string {
  const label = entry.summary || entry.content || fallback;
  return label.trim() || fallback;
}

/** Orders entries by when they happened. A recorded exchange is ordered by where it belongs in the run (`interactionPlacedAt`), which for a note is when Basil read it, so notes saved with their send time as the entry time still land in the right place. */
function stableChronologicalEntries(
  timeline: TimelineEntry[],
  interactionsByEntryId: ReadonlyMap<string, UserInteraction>,
): IndexedTimelineEntry[] {
  const placedAt = (entry: TimelineEntry): string => {
    const interaction = interactionsByEntryId.get(entry.id || entry.timestamp);
    return interaction ? interactionPlacedAt(interaction) : entry.timestamp;
  };
  return timeline
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => {
      const leftTime = timelineEntryTime(placedAt(left.entry));
      const rightTime = timelineEntryTime(placedAt(right.entry));
      if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) return leftTime - rightTime;
      if (Number.isFinite(leftTime) !== Number.isFinite(rightTime)) return Number.isFinite(leftTime) ? -1 : 1;
      return left.index - right.index;
    });
}

const APPROVAL_ACTIVITY_ENTRY_ID = /^approval-(?:wait|granted|denied)-(.+)$/;

/** An approval's activity entries repeat what its recorded interaction already shows, so they are dropped when that interaction exists. */
function isShadowedApprovalActivity(entry: TimelineEntry, interactionEntryIds: ReadonlySet<string>): boolean {
  const approvalId = APPROVAL_ACTIVITY_ENTRY_ID.exec(entry.id || '')?.[1];
  return approvalId !== undefined && interactionEntryIds.has(`user_interaction_${approvalId}`);
}

function phaseStageKey(entry: TimelineEntry): string {
  const phase = entry.metadata?.progress_phase || 'execution';
  const operation = entry.metadata?.progress_step || entry.summary || entry.content || phase;
  return `phase:${phase}:${operation}`;
}

function toolStageKey(entry: TimelineEntry): string {
  return `tool:${entry.correlation_id || entry.step_id || entry.id || entry.timestamp}`;
}

function artifactStageKey(entry: TimelineEntry): string {
  const artifact = entry.artifact;
  return `artifact:${artifact?.artifactId || entry.id || entry.timestamp}`;
}

function mergeStage(existing: AgentRunStage, update: AgentRunStage): AgentRunStage {
  const state = update.state === 'active' && (existing.state === 'completed' || existing.state === 'failed')
    ? existing.state
    : update.state;
  return {
    ...existing,
    label: existing.label || update.label,
    state,
    completedAt: state === 'completed' || state === 'failed' ? update.startedAt : existing.completedAt,
    artifactId: existing.artifactId || update.artifactId,
  };
}

function isPartialOutcome(outcome: string | undefined): boolean {
  const normalizedOutcome = outcome?.trim().toLowerCase();
  return normalizedOutcome === 'partial';
}

const AWAITING_USER_TASK_STATUSES: ReadonlySet<string> = new Set([
  'awaitingInput',
  'awaiting_user_input',
  'needs_clarification',
  'paused',
]);

interface StageSettlement {
  awaitingUser: boolean;
  isProcessing: boolean;
  isLatest: boolean;
  terminal: AgentRunPresentation['terminalState'];
}

// Live states only mean something while the run can still change them; a stopped or waiting run shows what happened, not motion.
function settledStage(stage: AgentRunStage, settlement: StageSettlement): AgentRunStage {
  if (stage.state === 'waiting') {
    if (settlement.awaitingUser) return stage;
    if (!settlement.isProcessing) return { ...stage, state: 'recorded' };
    return stage.kind === 'phase' && !settlement.isLatest ? { ...stage, state: 'recorded' } : stage;
  }
  if (stage.state !== 'active' || settlement.isProcessing) return stage;
  if (settlement.terminal === 'completed') {
    if (stage.kind === 'phase') return { ...stage, state: 'completed', completedAt: stage.completedAt || stage.startedAt };
    if (stage.kind === 'tool') return { ...stage, state: 'recorded' };
    return stage;
  }
  if (settlement.terminal === 'failed' || settlement.awaitingUser) return { ...stage, state: 'recorded' };
  return stage;
}

function terminalState(
  status: string,
  outcome: string | undefined,
  verificationStatus?: 'pending' | 'resolved',
): AgentRunPresentation['terminalState'] {
  if (verificationStatus === 'pending' && status !== 'canceled') return 'active';
  if (isPartialOutcome(outcome) || status === 'partial') return 'completed';
  if (status === 'failed' || status === 'canceled') return 'failed';
  if (status === 'completed') return 'completed';
  return 'active';
}

export function deriveAgentRunPresentation(
  timeline: TimelineEntry[],
  taskStatus: string,
  isProcessing: boolean,
  taskOutcome?: string,
  verificationStatus?: 'pending' | 'resolved',
): AgentRunPresentation {
  const stages: AgentRunStage[] = [];
  const indexesById = new Map<string, number>();
  let finalSummary: TimelineEntry | undefined;

  const appendOrMerge = (stage: AgentRunStage) => {
    const index = indexesById.get(stage.id);
    if (index === undefined) {
      indexesById.set(stage.id, stages.length);
      stages.push(stage);
      return;
    }
    stages[index] = mergeStage(stages[index], stage);
  };

  const interactionsByEntryId = new Map(
    userInteractionsFromTimeline(timeline).map(interaction => [interaction.entryId, interaction]),
  );

  const interactionEntryIds = new Set(interactionsByEntryId.keys());

  for (const { entry } of stableChronologicalEntries(timeline, interactionsByEntryId)) {
    if (entry.detail_kind === 'final_summary') {
      finalSummary = entry;
      continue;
    }

    if (isShadowedApprovalActivity(entry, interactionEntryIds)) continue;

    const interaction = interactionsByEntryId.get(entry.id || entry.timestamp);
    if (interaction) {
      appendOrMerge({
        id: `interaction:${interaction.entryId}`,
        kind: 'interaction',
        label: interactionAskerLabel(interaction),
        state: interactionStageState(interaction),
        startedAt: interaction.askedAt,
        completedAt: interaction.respondedAt,
        interaction,
      });
      continue;
    }

    const phase = entry.metadata?.progress_phase;
    if (typeof phase === 'string' && phase.trim()) {
      appendOrMerge({
        id: phaseStageKey(entry),
        kind: 'phase',
        label: userFacingLabel(entry, phase),
        state: stageState(timelineStatus(entry), 'recorded'),
        startedAt: entry.timestamp,
        phase: phase.trim(),
      });
      continue;
    }

    const isToolStart = entry.detail_kind === 'tool_input' || entry.type === 'tool_start';
    const isToolResult = entry.detail_kind === 'tool_result' || entry.type === 'tool_complete';
    if (isToolStart || isToolResult) {
      appendOrMerge({
        id: toolStageKey(entry),
        kind: 'tool',
        label: userFacingLabel(entry, 'Tool work'),
        state: stageState(timelineStatus(entry), isToolResult ? 'completed' : 'active'),
        startedAt: entry.timestamp,
      });
      continue;
    }

    if (entry.detail_kind === 'artifact') {
      appendOrMerge({
        id: artifactStageKey(entry),
        kind: 'artifact',
        label: entry.artifact?.displayName || userFacingLabel(entry, 'Created document'),
        state: entry.artifact?.lifecycle === 'unavailable' ? 'recorded' : 'completed',
        startedAt: entry.timestamp,
        completedAt: entry.timestamp,
        artifactId: entry.artifact?.artifactId,
      });
    }
  }

  const resolvedTerminalState = terminalState(taskStatus, taskOutcome, verificationStatus);
  const hasPartialOutcome = isPartialOutcome(taskOutcome) || taskStatus === 'partial';
  const stoppedByUser = taskStatus === 'canceled';
  const awaitingUser = AWAITING_USER_TASK_STATUSES.has(taskStatus);
  const lastStageIndex = stages.length - 1;
  const normalizedStages = stages.map((stage, index) => settledStage(stage, {
    awaitingUser,
    isProcessing,
    isLatest: index === lastStageIndex,
    terminal: resolvedTerminalState,
  }));

  if (finalSummary || resolvedTerminalState !== 'active') {
    normalizedStages.push({
      id: `outcome:${finalSummary?.id || resolvedTerminalState}`,
      kind: 'outcome',
      label: finalSummary
        ? userFacingLabel(finalSummary, 'Final result')
        : hasPartialOutcome
          ? 'Partial result'
          : resolvedTerminalState === 'failed'
            ? stoppedByUser ? 'Run stopped' : 'Run failed'
            : 'Run completed',
      state: resolvedTerminalState === 'failed' ? 'failed' : resolvedTerminalState === 'completed' ? 'completed' : 'active',
      startedAt: finalSummary?.timestamp || normalizedStages[normalizedStages.length - 1]?.startedAt || '',
      completedAt: resolvedTerminalState === 'active' ? undefined : finalSummary?.timestamp || normalizedStages[normalizedStages.length - 1]?.startedAt || '',
    });
  }

  return {
    stages: normalizedStages,
    terminalState: resolvedTerminalState,
    ...(stoppedByUser ? { stoppedByUser: true } : {}),
  };
}

export interface AgentRunOverviewStage {
  id: string;
  kind: 'phase' | 'interaction' | 'outcome';
  label: string;
  state: AgentRunStageState;
  startedAt: string;
  completedAt?: string;
  artifactCount: number;
  interaction?: UserInteraction;
}

export interface AgentRunOverviewPresentation {
  stages: AgentRunOverviewStage[];
  activityCount: number;
  artifactCount: number;
  terminalState: AgentRunPresentation['terminalState'];
  stoppedByUser?: boolean;
}

const OVERVIEW_PHASES: Record<string, { key: string; label: string }> = {
  routing: { key: 'setup', label: 'Preparing request' },
  provider: { key: 'setup', label: 'Preparing request' },
  analysis: { key: 'preparation', label: 'Preparing approach' },
  planning: { key: 'preparation', label: 'Preparing approach' },
  tool_setup: { key: 'preparation', label: 'Preparing approach' },
  skill_selection: { key: 'preparation', label: 'Preparing approach' },
  staged_tool_loading: { key: 'preparation', label: 'Preparing approach' },
  execution: { key: 'execution', label: 'Completing task' },
  finalization: { key: 'execution', label: 'Completing task' },
};

const CONTINUING_TASK_LABEL = 'Continuing task';

function overviewPhaseKey(stage: AgentRunStage): string {
  const phase = (stage.phase || '').trim().toLocaleLowerCase();
  return OVERVIEW_PHASES[phase]?.key || 'execution';
}

function overviewPhaseLabel(stage: AgentRunStage): string {
  const phase = (stage.phase || '').trim().toLocaleLowerCase();
  return OVERVIEW_PHASES[phase]?.label || 'Completing task';
}

function mergeOverviewPhase(
  existing: AgentRunOverviewStage,
  stage: AgentRunStage,
): AgentRunOverviewStage {
  return {
    ...existing,
    state: stage.state,
    completedAt: stage.completedAt || existing.completedAt,
  };
}

export function deriveAgentRunOverviewPresentation(
  presentation: AgentRunPresentation,
): AgentRunOverviewPresentation {
  const stages: AgentRunOverviewStage[] = [];
  const phaseIndexes = new Map<string, number>();
  let latestPhaseIndex: number | undefined;
  let artifactCount = 0;
  let outcome: AgentRunStage | undefined;
  // Set while work that follows an interaction has not started yet; the work then opens a new "Continuing task" chip below that interaction.
  let continuation: { startedAt: string; resumable: boolean } | undefined;

  const openContinuationChip = (key: string, stage: AgentRunStage, state: AgentRunStageState) => {
    const baseId = `overview:${key}`;
    phaseIndexes.set(key, stages.length);
    latestPhaseIndex = stages.length;
    continuation = undefined;
    stages.push({
      id: stages.some(existing => existing.id === baseId) ? `${baseId}:${stages.length}` : baseId,
      kind: 'phase',
      label: CONTINUING_TASK_LABEL,
      state,
      startedAt: stage.startedAt,
      completedAt: stage.completedAt,
      artifactCount: 0,
    });
  };

  for (const stage of presentation.stages) {
    if (stage.kind === 'phase') {
      const key = overviewPhaseKey(stage);
      const existingIndex = phaseIndexes.get(key);
      if (continuation && existingIndex === undefined) {
        openContinuationChip(key, stage, stage.state);
      } else if (existingIndex === undefined) {
        const baseId = `overview:${key}`;
        phaseIndexes.set(key, stages.length);
        latestPhaseIndex = stages.length;
        stages.push({
          id: stages.some(existing => existing.id === baseId) ? `${baseId}:${stages.length}` : baseId,
          kind: 'phase',
          label: overviewPhaseLabel(stage),
          state: stage.state,
          startedAt: stage.startedAt,
          completedAt: stage.completedAt,
          artifactCount: 0,
        });
      } else {
        latestPhaseIndex = existingIndex;
        stages[existingIndex] = mergeOverviewPhase(stages[existingIndex], stage);
      }
      continue;
    }

    if (stage.kind === 'tool') {
      // Tool work is not a chip of its own, but work that resumes after an interaction is what starts the next chip.
      if (continuation) {
        openContinuationChip('execution', stage, presentation.terminalState === 'active' ? 'active' : 'recorded');
      }
      continue;
    }

    if (stage.kind === 'interaction') {
      // A command Basil's own settings approved is not an exchange with the reader: it is no chip, and it does not end the work segment, so a run that approves hundreds of commands stays one stretch of work. The full record is in the activity list.
      if (stage.interaction?.automatic) continue;
      stages.push({
        id: `overview:${stage.id}`,
        kind: 'interaction',
        label: stage.label,
        state: stage.state,
        startedAt: stage.startedAt,
        completedAt: stage.completedAt,
        artifactCount: 0,
        interaction: stage.interaction,
      });
      if (latestPhaseIndex !== undefined) {
        // Any exchange with the user ends the work segment before it, so work that follows is shown below it instead of merging upward.
        phaseIndexes.clear();
        continuation = {
          startedAt: stage.completedAt || stage.startedAt,
          resumable: stage.state !== 'waiting' && stage.state !== 'recorded',
        };
      }
      continue;
    }

    if (stage.kind === 'artifact') {
      artifactCount += 1;
      if (continuation) {
        openContinuationChip('execution', stage, presentation.terminalState === 'active' ? 'active' : 'recorded');
      }
      if (latestPhaseIndex !== undefined) {
        stages[latestPhaseIndex] = {
          ...stages[latestPhaseIndex],
          artifactCount: stages[latestPhaseIndex].artifactCount + 1,
        };
      }
      continue;
    }

    if (stage.kind === 'outcome') outcome = stage;
  }

  const firstNonOutcomeStage = presentation.stages.find(stage => stage.kind !== 'outcome');
  if (stages.length === 0 && firstNonOutcomeStage) {
    stages.push({
      id: 'overview:activity',
      kind: 'phase',
      label: 'Run activity',
      state: firstNonOutcomeStage.state,
      startedAt: firstNonOutcomeStage.startedAt,
      completedAt: firstNonOutcomeStage.completedAt,
      artifactCount,
    });
  }

  const pendingContinuation = continuation as { startedAt: string; resumable: boolean } | undefined;
  if (pendingContinuation?.resumable && presentation.terminalState === 'active') {
    stages.push({
      id: `overview:execution:${stages.length}`,
      kind: 'phase',
      label: CONTINUING_TASK_LABEL,
      state: 'active',
      startedAt: pendingContinuation.startedAt,
      artifactCount: 0,
    });
  }

  if (outcome || presentation.terminalState !== 'active') {
    const terminalOutcome = outcome || {
      id: `outcome:${presentation.terminalState}`,
      kind: 'outcome' as const,
      label: presentation.terminalState === 'failed'
        ? presentation.stoppedByUser ? 'Run stopped' : 'Run failed'
        : 'Run completed',
      state: presentation.terminalState === 'failed' ? 'failed' as const : 'completed' as const,
      startedAt: stages[stages.length - 1]?.startedAt || '',
      completedAt: stages[stages.length - 1]?.completedAt,
    };
    stages.push({
      id: `overview:${terminalOutcome.id}`,
      kind: 'outcome',
      label: terminalOutcome.label,
      state: terminalOutcome.state,
      startedAt: terminalOutcome.startedAt,
      completedAt: terminalOutcome.completedAt,
      artifactCount: 0,
    });
  }

  const lastPhaseIndex = stages.reduce<number | undefined>(
    (latestIndex, stage, index) => stage.kind === 'phase' ? index : latestIndex,
    undefined,
  );
  const normalizedStages = stages.map((stage, index) => {
    if (stage.kind !== 'phase') return stage;
    if (presentation.terminalState === 'completed') {
      return { ...stage, state: 'completed' as const, completedAt: stage.completedAt || stage.startedAt };
    }
    if (stage.state === 'failed' || stage.state === 'waiting') return stage;
    if (presentation.terminalState === 'active' && index < (lastPhaseIndex ?? 0)) {
      return { ...stage, state: 'completed' as const, completedAt: stage.completedAt || stage.startedAt };
    }
    return stage;
  });

  return {
    stages: normalizedStages,
    activityCount: presentation.stages.length,
    artifactCount,
    terminalState: presentation.terminalState,
    ...(presentation.stoppedByUser ? { stoppedByUser: true } : {}),
  };
}
