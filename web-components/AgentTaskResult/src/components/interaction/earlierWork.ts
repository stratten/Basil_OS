import type { ThinkingSegment } from '../../types';
import type { UserInteraction, UserInteractionKind } from './userInteractions';

/** What the reasoning and the exchanges of one earlier turn add up to, for the row that folds them away. */
export interface EarlierWorkSummary {
  reasoningPasses: number;
  commandsApproved: number;
  commandsDeclined: number;
  /** Questions, credentials, command prompts and similar that the reader answered. */
  inputsSubmitted: number;
  /** Notes the reader sent while the run was going. */
  notesSent: number;
  /** Pauses, lost connections, and requests that were closed, timed out or canceled without an answer. */
  otherEvents: number;
}

const APPROVAL_KINDS: ReadonlySet<UserInteractionKind> = new Set(['approval', 'provider_permission']);

/** An answered request is one the reader supplied something for; a request left unanswered is counted as another event. */
const SUBMITTED_STATUSES: ReadonlySet<UserInteraction['status']> = new Set(['answered', 'approved', 'resolved']);

export function summarizeEarlierWork(segments: readonly ThinkingSegment[], interactions: readonly UserInteraction[]): EarlierWorkSummary {
  const summary: EarlierWorkSummary = {
    reasoningPasses: segments.length,
    commandsApproved: 0,
    commandsDeclined: 0,
    inputsSubmitted: 0,
    notesSent: 0,
    otherEvents: 0,
  };
  for (const interaction of interactions) {
    if (APPROVAL_KINDS.has(interaction.kind)) {
      if (interaction.status === 'approved') summary.commandsApproved += 1;
      else if (interaction.status === 'denied') summary.commandsDeclined += 1;
      else summary.otherEvents += 1;
    } else if (interaction.kind === 'guidance') {
      summary.notesSent += 1;
    } else if (interaction.kind === 'pause' || interaction.kind === 'connection_lost') {
      summary.otherEvents += 1;
    } else if (SUBMITTED_STATUSES.has(interaction.status)) {
      summary.inputsSubmitted += 1;
    } else {
      summary.otherEvents += 1;
    }
  }
  return summary;
}

function counted(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** The counts that are not zero, in the order a reader scans them: reasoning, commands, answers, notes, anything else. */
export function earlierWorkCounts(summary: EarlierWorkSummary): string[] {
  const counts: string[] = [];
  if (summary.reasoningPasses > 0) counts.push(counted(summary.reasoningPasses, 'reasoning pass', 'reasoning passes'));
  if (summary.commandsApproved > 0) counts.push(counted(summary.commandsApproved, 'command approved', 'commands approved'));
  if (summary.commandsDeclined > 0) counts.push(counted(summary.commandsDeclined, 'command declined', 'commands declined'));
  if (summary.inputsSubmitted > 0) counts.push(counted(summary.inputsSubmitted, 'input submitted', 'inputs submitted'));
  if (summary.notesSent > 0) counts.push(counted(summary.notesSent, 'note sent', 'notes sent'));
  if (summary.otherEvents > 0) counts.push(counted(summary.otherEvents, 'other event', 'other events'));
  return counts;
}

/** The work of a turn whose result is present, divided into what folds into the row and what stays on the page. */
export interface SettledWorkSplit {
  folded: { segments: ThinkingSegment[]; interactions: UserInteraction[] };
  visible: { segments: ThinkingSegment[]; interactions: UserInteraction[] };
}

/**
 * Divides the work of a turn that has its result the way the row for an earlier turn folds one: every reasoning pass and every exchange that has been dealt with goes into the row, however little of it there is. Only a request still waiting for the reader stays on the page, because it must never be folded away.
 */
export function splitSettledWork(
  segments: readonly ThinkingSegment[],
  interactions: readonly UserInteraction[],
): SettledWorkSplit {
  return {
    folded: {
      segments: [...segments],
      interactions: interactions.filter(interaction => interaction.status !== 'waiting'),
    },
    visible: {
      segments: [],
      interactions: interactions.filter(interaction => interaction.status === 'waiting'),
    },
  };
}
