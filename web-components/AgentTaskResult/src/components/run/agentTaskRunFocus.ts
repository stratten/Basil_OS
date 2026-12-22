import { deriveAgentTaskArtifacts } from '../artifacts/artifactDerivation';
import type { DisplayableAgentTask, ResultSeverity, StructuredFile, TimelineEntry } from '../../types';

export type AgentTaskRunKind = 'root' | 'follow_up';

export interface AgentTaskRunFocusSummary {
  id: string;
  kind: AgentTaskRunKind;
  ordinal: number;
  // Position among non-revision turns (1, 2, 3); an agent revision is `${parent}.${k}` (1.1, 2.1). This is what the rail and run map print.
  displayNumber: string;
  label: string;
  requestText: string;
  resultText: string;
  timestamp: string;
  taskStatus: string;
  outcome?: string;
  resultSeverity?: ResultSeverity;
  verificationStatus?: 'pending' | 'resolved';
  isProcessing: boolean;
  documentCount: number;
  hasVerifiedArtifactOutput?: boolean;
  structuredFiles: StructuredFile[];
  executionTimeline: TimelineEntry[];
  /** False while `executionTimeline` is the lean subset a long chain loads with: enough for the run's status, decisions and documents, but not its phase chips. Absent means complete. */
  timelineComplete?: boolean;
  modelUsed?: string;
}

// The backend `origin_type` recorded when Basil amends a run on its own because the outcome check found a gap. Only this kind of turn is a revision.
export const AGENT_REVISION_ORIGIN_TYPE = 'agent_follow_up';

// The backend `origin_type` recorded when a check the agent scheduled for itself comes due. It is a new turn in the chain, not an amendment, so it is never called a revision and carries no number.
export const SCHEDULED_CHECK_ORIGIN_TYPE = 'scheduled_follow_up';

// Numbers one turn per entry: non-revision turns count 1, 2, 3; an agent revision is `${parent}.${k}` for the nearest preceding non-revision turn; a scheduled check has no number (an empty string) and does not count toward the others.
export function agentTaskRunNumbers(originTypes: ReadonlyArray<string | undefined>): string[] {
  let primaryTurns = 0;
  let revisionsOfParent = 0;
  return originTypes.map((originType, index) => {
    if (index > 0 && originType === SCHEDULED_CHECK_ORIGIN_TYPE) return '';
    if (index > 0 && originType === AGENT_REVISION_ORIGIN_TYPE) {
      revisionsOfParent += 1;
      return `${primaryTurns}.${revisionsOfParent}`;
    }
    primaryTurns += 1;
    revisionsOfParent = 0;
    return String(primaryTurns);
  });
}

// An agent revision's number carries a dot (1.1), which is what the rail and run map widen their badge for.
export function isRevisionNumber(displayNumber: string): boolean {
  return displayNumber.includes('.');
}

// Labels one turn per entry. User follow-ups are counted on their own. An agent revision is named for the turn it revises ("Agent revision 2 of Follow-up 4") and a scheduled check for the turn that asked for it ("Scheduled check 3 of Follow-up 4"), so an automatic turn is never mistaken for something the user asked and its label points at text that is visible in the same chain. Revisions and scheduled checks each count up from 1 within one turn.
export function agentTaskRunLabels(originTypes: ReadonlyArray<string | undefined>): string[] {
  let userFollowUps = 0;
  let revisedTurnName = 'the initial request';
  let revisionsOfTurn = 0;
  let scheduledChecksOfTurn = 0;
  return originTypes.map((originType, index) => {
    if (index === 0) return 'Initial request';
    if (originType === SCHEDULED_CHECK_ORIGIN_TYPE) {
      scheduledChecksOfTurn += 1;
      return `Scheduled check ${scheduledChecksOfTurn} of ${revisedTurnName}`;
    }
    if (originType === AGENT_REVISION_ORIGIN_TYPE) {
      revisionsOfTurn += 1;
      return `Agent revision ${revisionsOfTurn} of ${revisedTurnName}`;
    }
    userFollowUps += 1;
    revisedTurnName = `Follow-up ${userFollowUps}`;
    revisionsOfTurn = 0;
    scheduledChecksOfTurn = 0;
    return revisedTurnName;
  });
}

// Labels every historical turn followed by the current turn, in display order.
export function agentTaskRunLabelsForTask(displaySource: DisplayableAgentTask): string[] {
  return agentTaskRunLabels([
    ...displaySource.agentTaskHistory.map(item => item.originType),
    displaySource.currentTurnOriginType,
  ]);
}

// Numbers every historical turn followed by the current turn, in display order.
export function agentTaskRunNumbersForTask(displaySource: DisplayableAgentTask): string[] {
  return agentTaskRunNumbers([
    ...displaySource.agentTaskHistory.map(item => item.originType),
    displaySource.currentTurnOriginType,
  ]);
}

interface ArtifactTally {
  documentCount: number;
  hasVerifiedArtifactOutput: boolean;
}

// An earlier turn keeps the same files and timeline arrays from one update to the next, and the store copies them when it files a turn away and never changes them in place afterward, so an earlier turn's tally is kept against those arrays. A long chain then rescans only the current turn when the run updates. The current turn's own arrays are changed in place as it streams, so its tally is never kept.
const artifactTallies = new WeakMap<StructuredFile[], WeakMap<TimelineEntry[], ArtifactTally>>();

function tallyArtifacts(files: StructuredFile[], timeline: TimelineEntry[], keep: boolean): ArtifactTally {
  const cacheable = keep && Array.isArray(files) && Array.isArray(timeline);
  const cached = cacheable ? artifactTallies.get(files)?.get(timeline) : undefined;
  if (cached) return cached;
  const produced = deriveAgentTaskArtifacts(files, timeline).produced;
  const tally = {
    documentCount: produced.length,
    hasVerifiedArtifactOutput: produced.some(artifact => artifact.verification.status === 'verified'),
  };
  if (cacheable) {
    let byTimeline = artifactTallies.get(files);
    if (!byTimeline) {
      byTimeline = new WeakMap();
      artifactTallies.set(files, byTimeline);
    }
    byTimeline.set(timeline, tally);
  }
  return tally;
}

export function deriveAgentTaskRunFocusSummaries(
  displaySource: DisplayableAgentTask,
  isProcessing: boolean,
  // Complete timelines fetched on demand, by turn id. A run found here uses it in place of the lean timeline it arrived with.
  loadedTimelines?: ReadonlyMap<string, TimelineEntry[]>,
): AgentTaskRunFocusSummary[] {
  const labels = agentTaskRunLabelsForTask(displaySource);
  const numbers = agentTaskRunNumbersForTask(displaySource);
  const historicalRuns = displaySource.agentTaskHistory.map((item, index) => {
    const loadedTimeline = loadedTimelines?.get(item.id);
    const executionTimeline = loadedTimeline ?? item.executionTimeline ?? [];
    const tally = tallyArtifacts(item.files, executionTimeline, true);
    return {
      id: item.id,
      kind: index === 0 ? 'root' as const : 'follow_up' as const,
      ordinal: index + 1,
      displayNumber: numbers[index],
      label: labels[index],
      requestText: item.agentTaskText,
      resultText: item.result,
      timestamp: item.timestamp,
      taskStatus: item.status ?? 'completed',
      outcome: item.outcome,
      resultSeverity: item.resultSeverity,
      verificationStatus: item.verificationStatus,
      isProcessing: false,
      documentCount: tally.documentCount,
      hasVerifiedArtifactOutput: tally.hasVerifiedArtifactOutput,
      structuredFiles: item.files,
      executionTimeline,
      timelineComplete: loadedTimeline !== undefined || item.timelineComplete !== false,
      modelUsed: item.modelUsed,
    };
  });
  const ordinal = historicalRuns.length + 1;
  const currentRunId = displaySource.currentTurnTaskId || displaySource.agentTaskId;
  const currentTally = tallyArtifacts(displaySource.structuredFiles, displaySource.executionTimeline, false);

  const currentRun: AgentTaskRunFocusSummary = {
    id: currentRunId,
    kind: historicalRuns.length === 0 ? 'root' : 'follow_up',
    ordinal,
    displayNumber: numbers[historicalRuns.length],
    label: labels[historicalRuns.length],
    requestText: displaySource.originalPrompt,
    resultText: displaySource.result,
    timestamp: displaySource.timestamp || '',
    taskStatus: displaySource.isCanceled ? 'canceled' : displaySource.status,
    outcome: displaySource.outcome,
    resultSeverity: displaySource.resultSeverity,
    verificationStatus: displaySource.verificationStatus,
    isProcessing,
    documentCount: currentTally.documentCount,
    hasVerifiedArtifactOutput: currentTally.hasVerifiedArtifactOutput,
    structuredFiles: displaySource.structuredFiles,
    executionTimeline: displaySource.executionTimeline,
    timelineComplete: true,
    modelUsed: displaySource.modelUsed ?? displaySource.originalModelId,
  };

  // A run id must appear once: the rail, the focus lookup and the expanded group all find a run by id, so a repeat would draw a second copy under the first one's label. The current turn replaces a history item with the same id, in that item's place and under its label and number, because it is the fresher copy of the same turn. Of two history items sharing an id the first is kept.
  const runs: AgentTaskRunFocusSummary[] = [];
  const positionById = new Map<string, number>();
  for (const run of historicalRuns) {
    if (positionById.has(run.id)) continue;
    positionById.set(run.id, runs.length);
    runs.push(run);
  }
  const replacedPosition = positionById.get(currentRunId);
  if (replacedPosition === undefined) {
    runs.push(currentRun);
  } else {
    const replaced = runs[replacedPosition];
    runs[replacedPosition] = {
      ...currentRun,
      kind: replaced.kind,
      ordinal: replaced.ordinal,
      displayNumber: replaced.displayNumber,
      label: replaced.label,
    };
  }
  return runs;
}

export function resolveFocusedRun(
  runs: AgentTaskRunFocusSummary[],
  focusedRunId: string | undefined,
): AgentTaskRunFocusSummary {
  const fallback = runs[runs.length - 1];
  if (!fallback) {
    throw new Error('A displayable Agent Task must contain a current run.');
  }
  return runs.find(run => run.id === focusedRunId) || fallback;
}
