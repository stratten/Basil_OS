import type { ApprovalContentPreviewEntry, ResponseTimeLimit, ThinkingSegment, TimelineEntry } from '../../types';
import { parseContentPreview } from '../../services/approvalExplanation';
import { timelineEntryTime } from '../run/timelineEntryTime';
import { decisionsMessageLabel, decisionsMessageSummary } from './decisionsMessage';
import { parseResponseTimeLimit } from './responseTimeLimit';

export type UserInteractionKind =
  | 'clarification'
  | 'approval'
  | 'credential'
  | 'provider_target'
  | 'command_input'
  | 'provider_input'
  | 'provider_permission'
  | 'guidance'
  | 'pause'
  | 'connection_lost'
  | 'connection_token';

export type UserInteractionStatus =
  | 'waiting'
  | 'answered'
  | 'dismissed'
  | 'approved'
  | 'denied'
  | 'timed_out'
  | 'canceled'
  | 'resolved'
  | 'unrecorded';

export interface UserInteraction {
  id: string;
  entryId: string;
  kind: UserInteractionKind;
  status: UserInteractionStatus;
  prompt: string;
  askedAt: string;
  response?: string;
  responseHidden: boolean;
  respondedAt?: string;
  options: string[];
  /** Present only while the request is waiting and stops waiting on its own. */
  timeLimit?: ResponseTimeLimit;
  /** For approvals: the agent's plain-language explanation of what the command does. */
  purpose?: string;
  /** Set to `basil` when Basil composed `purpose` itself; otherwise the agent wrote it. */
  purposeSource?: 'basil';
  /** For approvals recorded without an explanation, when one was required. */
  purposeMissing?: boolean;
  scriptPath?: string;
  scriptNotice?: string;
  /** For approvals of a send or post: the recipient, subject and message the call would carry. */
  contentPreview?: ApprovalContentPreviewEntry[];
  /** The full script text, capped when recorded; `scriptTruncated` is set when the cap cut it short. */
  scriptContent?: string;
  scriptTruncated?: boolean;
  /** For an approved command: Basil's own settings approved it without asking, so `response` holds the reason and nothing here was the reader's decision. */
  automatic?: boolean;
  /** For an automatically approved command: the backend's read-only check proved it only looks at things. Set only together with `automatic`. */
  readOnly?: boolean;
}

export type ReasoningBlock =
  | { type: 'reasoning'; key: string; segments: ThinkingSegment[] }
  | { type: 'interaction'; key: string; interaction: UserInteraction };

const KINDS: ReadonlySet<string> = new Set([
  'clarification',
  'approval',
  'credential',
  'provider_target',
  'command_input',
  'provider_input',
  'provider_permission',
  'guidance',
  'pause',
  'connection_lost',
  'connection_token',
]);

const STATUSES: ReadonlySet<string> = new Set([
  'waiting',
  'answered',
  'dismissed',
  'approved',
  'denied',
  'timed_out',
  'canceled',
  'resolved',
]);

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function recordedInteraction(entry: TimelineEntry): UserInteraction | null {
  if (entry.detail_kind !== 'user_interaction') return null;
  const raw = entry.metadata?.user_interaction;
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const kind = text(record.kind);
  const status = text(record.status);
  if (!kind || !KINDS.has(kind) || !status || !STATUSES.has(status)) return null;
  return {
    id: text(record.interaction_id) || entry.id || entry.timestamp,
    entryId: entry.id || entry.timestamp,
    kind: kind as UserInteractionKind,
    status: status as UserInteractionStatus,
    prompt: text(record.prompt) || entry.content || '',
    askedAt: text(record.asked_at) || entry.timestamp,
    response: typeof record.response === 'string' ? record.response : undefined,
    responseHidden: record.response_hidden === true,
    respondedAt: text(record.responded_at),
    options: Array.isArray(record.options) ? record.options.filter((option): option is string => typeof option === 'string') : [],
    timeLimit: status === 'waiting' ? parseResponseTimeLimit(record.time_limit) : undefined,
    purpose: text(record.purpose),
    purposeSource: text(record.purpose) && record.purpose_source === 'basil' ? 'basil' : undefined,
    purposeMissing: record.purpose_missing === true ? true : undefined,
    scriptPath: text(record.script_path),
    scriptNotice: text(record.script_notice),
    contentPreview: parseContentPreview(record.content_preview),
    scriptContent: text(record.script_content),
    scriptTruncated: record.script_truncated === true ? true : undefined,
    automatic: record.automatic === true && kind === 'approval' && status === 'approved' ? true : undefined,
    readOnly: record.read_only === true && record.automatic === true && kind === 'approval' && status === 'approved' ? true : undefined,
  };
}

function legacyClarification(entry: TimelineEntry): UserInteraction | null {
  if (entry.detail_kind !== 'tool_input' || entry.metadata?.tool_name !== 'request_user_input') return null;
  let prompt = '';
  try {
    const parsed = JSON.parse(entry.body || '') as { prompt?: unknown };
    prompt = text(parsed.prompt) || '';
  } catch {
    prompt = '';
  }
  if (!prompt) return null;
  const entryId = entry.id || entry.timestamp;
  return {
    id: entryId,
    entryId,
    kind: 'clarification',
    status: 'unrecorded',
    prompt: prompt.replace(/\\n/g, '\n'),
    askedAt: entry.timestamp,
    responseHidden: false,
    options: [],
  };
}

export interface UserInteractionOptions {
  /** The run already finished or was canceled, so nothing can still be waiting on the user. */
  runEnded?: boolean;
}

/** When an exchange belongs in the run's chronology. A note waits in a queue until the agent's next model call, so it belongs where Basil read it, not where the reader sent it: work done while it waited stays above it. `askedAt` is still the send time shown on the card. Everything else belongs where it was asked. */
export function interactionPlacedAt(interaction: Pick<UserInteraction, 'kind' | 'askedAt' | 'respondedAt'>): string {
  return interaction.kind === 'guidance' && interaction.respondedAt ? interaction.respondedAt : interaction.askedAt;
}

/** Return the ask/response exchanges recorded in a task timeline, oldest first. Tasks recorded before exchanges were persisted fall back to their clarification questions, without answers. A request still marked waiting on a run that has ended is stale and is presented as canceled. */
export function userInteractionsFromTimeline(
  timeline: TimelineEntry[] | undefined,
  options: UserInteractionOptions = {},
): UserInteraction[] {
  const entries = timeline || [];
  const recorded = entries.map(recordedInteraction).filter((interaction): interaction is UserInteraction => interaction !== null);
  const interactions = (recorded.length > 0
    ? recorded
    : entries.map(legacyClarification).filter((interaction): interaction is UserInteraction => interaction !== null))
    .map((interaction): UserInteraction => (
      options.runEnded && interaction.status === 'waiting'
        ? { ...interaction, status: 'canceled' }
        : interaction
    ));
  return interactions
    .map((interaction, index) => ({ interaction, index }))
    .sort((left, right) => {
      const leftTime = timelineEntryTime(interactionPlacedAt(left.interaction));
      const rightTime = timelineEntryTime(interactionPlacedAt(right.interaction));
      if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) return leftTime - rightTime;
      return left.index - right.index;
    })
    .map(({ interaction }) => interaction);
}

/** Interleave reasoning passes with the exchanges that happened between them. A pass without a recorded time is placed after every exchange, because such passes only survive from the final resumed run. */
export function splitReasoningAroundInteractions(
  segments: ThinkingSegment[],
  interactions: UserInteraction[],
): ReasoningBlock[] {
  const slots: ThinkingSegment[][] = interactions.map(() => []);
  slots.push([]);
  for (const segment of segments) {
    const recordedTime = segment.recordedAt ? timelineEntryTime(segment.recordedAt) : Number.NaN;
    let slot = interactions.length;
    if (Number.isFinite(recordedTime)) {
      const nextIndex = interactions.findIndex(interaction => {
        const placedTime = timelineEntryTime(interactionPlacedAt(interaction));
        return Number.isFinite(placedTime) && recordedTime <= placedTime;
      });
      slot = nextIndex === -1 ? interactions.length : nextIndex;
    }
    slots[slot].push(segment);
  }

  const blocks: ReasoningBlock[] = [];
  slots.forEach((slotSegments, index) => {
    if (slotSegments.length > 0) {
      blocks.push({ type: 'reasoning', key: `reasoning-${index}`, segments: slotSegments });
    }
    const interaction = interactions[index];
    if (interaction) blocks.push({ type: 'interaction', key: `interaction-${interaction.entryId}`, interaction });
  });
  return blocks;
}

/** A run of routine checks folded into one row: the reasoning and the automatically approved read-only commands between the first check and the last. */
export type MonitoringBlock = { type: 'monitoring'; key: string; blocks: ReasoningBlock[]; checks: UserInteraction[] };

export type DisplayBlock = ReasoningBlock | MonitoringBlock;

/** Fewer checks than this are shown as the ordinary cards; a single read-only command is not yet a pattern worth folding. */
export const MIN_MONITORING_CHECKS = 2;

/** A command that needed no answer and that the backend proved read-only. This is the only signal used, so an automatically approved action that changes something is never folded away. */
export function isRoutineCheck(interaction: UserInteraction): boolean {
  return interaction.kind === 'approval' && interaction.status === 'approved' && interaction.automatic === true && interaction.readOnly === true;
}

/** Fold each uninterrupted run of routine checks into one monitoring block. Reasoning between two checks goes inside the fold, while reasoning after the last check stays outside, because it is the latest thing the run did. Any other exchange, such as a question, a manual approval, or an automatic command that changes something, ends the run and stays visible. */
export function groupRoutineChecks(blocks: ReasoningBlock[]): DisplayBlock[] {
  const grouped: DisplayBlock[] = [];
  let run: ReasoningBlock[] = [];
  let heldReasoning: ReasoningBlock[] = [];
  let checks: UserInteraction[] = [];

  const flush = () => {
    if (checks.length >= MIN_MONITORING_CHECKS) {
      grouped.push({ type: 'monitoring', key: `monitoring-${checks[0].entryId}`, blocks: run, checks });
    } else {
      grouped.push(...run);
    }
    grouped.push(...heldReasoning);
    run = [];
    heldReasoning = [];
    checks = [];
  };

  for (const block of blocks) {
    if (block.type === 'interaction' && isRoutineCheck(block.interaction)) {
      run.push(...heldReasoning, block);
      heldReasoning = [];
      checks.push(block.interaction);
    } else if (block.type === 'reasoning' && checks.length > 0 && heldReasoning.length === 0) {
      heldReasoning.push(block);
    } else {
      if (checks.length > 0) flush();
      grouped.push(block);
    }
  }
  if (checks.length > 0) flush();
  return grouped;
}

/** These requests show their own countdown on the card you answer them with, so the transcript does not run a second clock beside it. */
const KINDS_WITH_COUNTDOWN_CARD: ReadonlySet<UserInteractionKind> = new Set(['approval', 'command_input', 'connection_token']);

/** The countdown the transcript should show for an exchange: one that is still waiting, has a limit, and has no card of its own. */
export function interactionTranscriptCountdown(
  interaction: Pick<UserInteraction, 'kind' | 'status' | 'timeLimit'>,
): ResponseTimeLimit | undefined {
  if (interaction.status !== 'waiting' || KINDS_WITH_COUNTDOWN_CARD.has(interaction.kind)) return undefined;
  return interaction.timeLimit;
}

export function isApprovalLikeInteraction(interaction: Pick<UserInteraction, 'kind'>): boolean {
  return interaction.kind === 'approval' || interaction.kind === 'provider_permission';
}

export type InteractionSpeaker = 'app' | 'user';

/** A leading-space class suffix for a waiting run-control stage; empty for every other stage. */
export function runControlStageClass(stage: { kind: string; state: string; interaction?: Pick<UserInteraction, 'kind'> }): string {
  if (stage.kind !== 'interaction' || stage.state !== 'waiting') return '';
  const tone = runControlTone(stage.interaction);
  return tone ? ` is-run-control-${tone}` : '';
}

export type RunControlTone = 'neutral' | 'notice';

/** Notes, pauses, and lost connections are run controls, not questions: while waiting they are never "Your turn" (amber). A pause or queued note is neutral; a lost connection is a notice. */
export function runControlTone(interaction: Pick<UserInteraction, 'kind'> | undefined): RunControlTone | null {
  if (!interaction) return null;
  if (interaction.kind === 'connection_lost') return 'notice';
  if (interaction.kind === 'pause' || interaction.kind === 'guidance') return 'neutral';
  return null;
}

/** A note you send or a pause you request starts with you; every other exchange starts with Basil, a command, or a provider. */
export function interactionAskerSpeaker(interaction: Pick<UserInteraction, 'kind'>): InteractionSpeaker {
  return interaction.kind === 'guidance' || interaction.kind === 'pause' ? 'user' : 'app';
}

/** Who produced the second half of the exchange: your answer, or Basil acknowledging your note or a stopped pause. */
export function interactionResponseSpeaker(interaction: Pick<UserInteraction, 'kind' | 'status'> & Partial<Pick<UserInteraction, 'automatic'>>): InteractionSpeaker {
  if (interaction.kind === 'guidance' || interaction.automatic) return 'app';
  if (interaction.kind === 'pause' || interaction.kind === 'connection_lost') {
    return interaction.status === 'resolved' ? 'user' : 'app';
  }
  return 'user';
}

export function interactionAskerLabel(interaction: Pick<UserInteraction, 'kind'> & Partial<Pick<UserInteraction, 'prompt'>>): string {
  if (interaction.kind === 'guidance') {
    const decisions = decisionsMessageLabel(interaction.prompt);
    if (decisions) return decisions;
  }
  switch (interaction.kind) {
    case 'approval':
      return 'Basil asked to run';
    case 'credential':
      return 'Basil asked for Keychain access';
    case 'provider_target':
      return 'Basil asked you to confirm';
    case 'command_input':
      return 'A command asked you';
    case 'provider_input':
      return 'A provider asked you';
    case 'provider_permission':
      return 'A provider asked permission';
    case 'guidance':
      return 'You sent Basil a note';
    case 'pause':
      return 'You paused the run';
    case 'connection_lost':
      return 'Basil lost its connection';
    case 'connection_token':
      return 'Basil asked you to connect';
    default:
      return 'Basil asked';
  }
}

function runControlResponseLabel(kind: UserInteractionKind | undefined, status: UserInteractionStatus): string | null {
  if (kind === 'guidance') {
    if (status === 'waiting') return "Waiting for Basil's next step";
    if (status === 'resolved') return 'Basil read it at its next step';
    if (status === 'canceled') return 'Not delivered: the run finished first';
  }
  if (kind === 'pause') {
    if (status === 'waiting') return 'Paused until you resume';
    if (status === 'resolved') return 'You resumed';
    if (status === 'canceled') return 'Stopped while paused';
  }
  if (kind === 'connection_lost') {
    if (status === 'waiting') return 'Saved and paused until you resume';
    if (status === 'resolved') return 'You resumed';
    if (status === 'canceled') return 'Stopped while interrupted';
  }
  if (kind === 'connection_token') {
    if (status === 'waiting') return 'Waiting for the token';
    if (status === 'approved') return 'You connected';
    if (status === 'dismissed') return 'You canceled';
    if (status === 'resolved') return 'The connection failed';
    if (status === 'timed_out') return 'No token before the time limit';
    if (status === 'canceled') return 'Canceled before a token was entered';
  }
  return null;
}

export function interactionResponseLabel(
  interaction: Pick<UserInteraction, 'status' | 'response' | 'responseHidden'> & Partial<Pick<UserInteraction, 'kind' | 'automatic'>>,
): string {
  if (interaction.automatic && interaction.status === 'approved') return 'Approved automatically';
  const runControlLabel = runControlResponseLabel(interaction.kind, interaction.status);
  if (runControlLabel) return runControlLabel;
  switch (interaction.status) {
    case 'waiting':
      return 'Waiting for your answer';
    case 'answered':
      return interaction.responseHidden ? 'You answered (hidden)' : 'You answered';
    case 'dismissed':
      return 'You closed this without answering';
    case 'approved':
      return 'You approved';
    case 'denied':
      return 'You declined';
    case 'timed_out':
      return 'No answer before the time limit';
    case 'canceled':
      return 'Canceled - the run ended before this was answered';
    case 'unrecorded':
      return 'Your answer was not recorded for this task';
    default:
      return 'You responded';
  }
}

const STATUSES_WITH_RESPONSE_TEXT: ReadonlySet<UserInteraction['status']> = new Set([
  'answered',
  'approved',
  'denied',
  'resolved',
]);

export function visibleInteractionResponse(
  interaction: Pick<UserInteraction, 'status' | 'response' | 'responseHidden'>,
): string | null {
  if (interaction.responseHidden || !STATUSES_WITH_RESPONSE_TEXT.has(interaction.status)) return null;
  const response = interaction.response?.trim();
  return response ? response : null;
}

function truncate(value: string, limit: number): string {
  const singleLine = value.replace(/\s+/g, ' ').trim();
  return singleLine.length > limit ? `${singleLine.slice(0, limit - 1)}…` : singleLine;
}

export function interactionSummary(interaction: UserInteraction): string {
  const decisions = interaction.kind === 'guidance' ? decisionsMessageSummary(interaction.prompt) : null;
  const asked = decisions ?? `${interactionAskerLabel(interaction)}: ${truncate(interaction.prompt, 90)}`;
  const response = visibleInteractionResponse(interaction);
  const answer = response
    ? `${interactionResponseLabel(interaction)}: ${truncate(response, 90)}`
    : interactionResponseLabel(interaction);
  return `${asked}\n${answer}`;
}
