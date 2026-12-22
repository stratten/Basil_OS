import { randomUUID } from 'node:crypto';
import type { TranscriptLineDto } from './meetingTranscript';
import { parseInternetDateTime } from './meetingTranscript';

type JsonRecord = Record<string, unknown>;

/** `AnalysisMode`. */
export const ANALYSIS_MODES = ['action_items', 'suggested_actions', 'summary', 'decisions', 'questions', 'sentiment', 'custom'] as const;
export type AnalysisMode = (typeof ANALYSIS_MODES)[number];

export function isAnalysisMode(value: unknown): value is AnalysisMode {
  return typeof value === 'string' && (ANALYSIS_MODES as readonly string[]).includes(value);
}

/** `AnalysisMode.displayName`. */
export function analysisModeDisplayName(mode: string): string | null {
  switch (mode) {
    case 'action_items':
      return 'Action Items';
    case 'suggested_actions':
      return 'To-Do Suggestions';
    case 'summary':
      return 'Summary';
    case 'decisions':
      return 'Key Decisions';
    case 'questions':
      return 'Questions & Answers';
    case 'sentiment':
      return 'Sentiment Analysis';
    case 'custom':
      return 'Custom Analysis';
    default:
      return null;
  }
}

/** Raised when a backend analysis does not decode the way `MeetingAnalysisResult` requires. */
export class AnalysisDecodeError extends Error {}

function record(value: unknown, path: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AnalysisDecodeError(`${path} is not an object`);
  return value as JsonRecord;
}

function reqString(obj: JsonRecord, key: string, path: string): string {
  const value = obj[key];
  if (typeof value !== 'string') throw new AnalysisDecodeError(`${path}.${key} is not a string`);
  return value;
}

function reqNumber(obj: JsonRecord, key: string, path: string): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new AnalysisDecodeError(`${path}.${key} is not a number`);
  return value;
}

function reqBool(obj: JsonRecord, key: string, path: string): boolean {
  const value = obj[key];
  if (typeof value !== 'boolean') throw new AnalysisDecodeError(`${path}.${key} is not a boolean`);
  return value;
}

function optString(obj: JsonRecord, key: string, path: string): string | null {
  const value = obj[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new AnalysisDecodeError(`${path}.${key} is not a string`);
  return value;
}

function optNumber(obj: JsonRecord, key: string, path: string): number | null {
  const value = obj[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new AnalysisDecodeError(`${path}.${key} is not a number`);
  return value;
}

function optInt(obj: JsonRecord, key: string, path: string): number | null {
  const value = optNumber(obj, key, path);
  if (value !== null && !Number.isInteger(value)) throw new AnalysisDecodeError(`${path}.${key} is not an integer`);
  return value;
}

function optStringArray(obj: JsonRecord, key: string, path: string): string[] | null {
  const value = obj[key];
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) throw new AnalysisDecodeError(`${path}.${key} is not a string array`);
  return value as string[];
}

function optArray<T>(obj: JsonRecord, key: string, path: string, map: (entry: JsonRecord, entryPath: string) => T): T[] | null {
  const value = obj[key];
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw new AnalysisDecodeError(`${path}.${key} is not an array`);
  return value.map((entry, index) => map(record(entry, `${path}.${key}[${index}]`), `${path}.${key}[${index}]`));
}

/** `MeetingActionProposalDTO` as `MeetingAnalysisResultDTOBuilder.proposalDTO` seeds it from the persisted proposal. */
export interface MeetingActionProposalRecord {
  id: string;
  sourceActionItemIndex: number | null;
  sourceActionItemIndexes: number[] | null;
  sourceTask: string;
  sourceContext: string | null;
  sourceTimestamp: number | null;
  sourceSpeaker: string | null;
  suggestedAgentTask: string;
  capabilityType: string;
  confidence: number;
  whyBasilCanHelp: string;
  missingInformation: string[];
  requiresUserConfirmation: boolean;
  executionMode: string | null;
  workspaceSource: string;
  executionStatus: string;
  submittedAgentTaskId: string | null;
  todoId: string | null;
  /** The label the analysis model gave suggestions that belong together, or null. */
  relatedGroupLabel: string | null;
  /** The ids of the proposals this one combines; empty for an ordinary proposal. */
  combinedFromIds: string[];
  /** The combination that stands in for this proposal while it is combined, or null. */
  combinedIntoId: string | null;
}

export function decodeProposal(p: JsonRecord, path: string): MeetingActionProposalRecord {
  const indexes = p.source_action_item_indexes;
  if (indexes !== undefined && indexes !== null && (!Array.isArray(indexes) || indexes.some((v) => !Number.isInteger(v)))) {
    throw new AnalysisDecodeError(`${path}.source_action_item_indexes is not an integer array`);
  }
  const missing = optStringArray(p, 'missing_information', path);
  if (missing === null) throw new AnalysisDecodeError(`${path}.missing_information is missing`);
  return {
    id: reqString(p, 'id', path),
    sourceActionItemIndex: optInt(p, 'source_action_item_index', path),
    sourceActionItemIndexes: Array.isArray(indexes) ? (indexes as number[]) : null,
    sourceTask: reqString(p, 'source_task', path),
    sourceContext: optString(p, 'source_context', path),
    sourceTimestamp: optNumber(p, 'source_timestamp', path),
    sourceSpeaker: optString(p, 'source_speaker', path),
    suggestedAgentTask: reqString(p, 'suggested_agent_task', path),
    capabilityType: reqString(p, 'capability_type', path),
    confidence: reqNumber(p, 'confidence', path),
    whyBasilCanHelp: reqString(p, 'why_basil_can_help', path),
    missingInformation: missing,
    requiresUserConfirmation: reqBool(p, 'requires_user_confirmation', path),
    executionMode: optString(p, 'execution_mode', path),
    workspaceSource: reqString(p, 'workspace_source', path),
    executionStatus: reqString(p, 'execution_status', path),
    submittedAgentTaskId: optString(p, 'submitted_agent_task_id', path),
    todoId: optString(p, 'todo_id', path),
    relatedGroupLabel: optString(p, 'related_group_label', path),
    combinedFromIds: optStringArray(p, 'combined_from_ids', path) ?? [],
    combinedIntoId: optString(p, 'combined_into_id', path),
  };
}

function decodeMoment(m: JsonRecord, path: string): JsonRecord {
  return { id: randomUUID(), timestamp: reqNumber(m, 'timestamp', path), description: reqString(m, 'description', path), context: reqString(m, 'context', path) };
}

function decodeSentiment(raw: unknown, path: string): JsonRecord | null {
  if (raw === undefined || raw === null) return null;
  const s = record(raw, path);
  let speakerSentiments: JsonRecord | null = null;
  if (s.speaker_sentiments !== undefined && s.speaker_sentiments !== null) {
    const speakers = record(s.speaker_sentiments, `${path}.speaker_sentiments`);
    speakerSentiments = {};
    for (const [name, value] of Object.entries(speakers)) {
      const entryPath = `${path}.speaker_sentiments.${name}`;
      const entry = record(value, entryPath);
      speakerSentiments[name] = {
        sentiment: reqString(entry, 'sentiment', entryPath),
        engagement: reqString(entry, 'engagement', entryPath),
        keyContributions: reqString(entry, 'key_contributions', entryPath),
      };
    }
  }
  return {
    overallSentiment: reqString(s, 'overall_sentiment', path),
    sentimentScore: reqNumber(s, 'sentiment_score', path),
    engagementLevel: reqString(s, 'engagement_level', path),
    speakerSentiments,
    positiveMoments: optArray(s, 'positive_moments', path, decodeMoment),
    negativeMoments: optArray(s, 'negative_moments', path, decodeMoment),
    toneIndicators: optStringArray(s, 'tone_indicators', path),
  };
}

/** `MeetingAnalysisResult.formattedDuration`. */
export function formattedAnalysisDuration(seconds: number): string {
  const whole = Math.trunc(seconds);
  return `${Math.trunc(whole / 60)}m ${whole % 60}s`;
}

/** `MeetingAnalysisResult.formattedProcessingTime`. */
export function formattedProcessingTime(seconds: number): string {
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const whole = Math.trunc(seconds);
  return `${Math.trunc(whole / 60)}m ${whole % 60}s`;
}

/** `MeetingAnalysisResultDTOBuilder.validMeetingStartTime`. */
export function validMeetingStartTime(startTime: unknown): string | null {
  if (typeof startTime !== 'string') return null;
  const trimmed = startTime.trim();
  return trimmed && parseInternetDateTime(trimmed) !== null ? trimmed : null;
}

export interface MeetingAnalysisResultDto extends JsonRecord {
  meetingId: string | null;
  filename: string | null;
  customInstructions: string | null;
  suggestedActions: MeetingActionProposalRecord[] | null;
  meetingName: string | null;
  meetingPurpose: string | null;
  participants: string[] | null;
  meetingStartTime: string | null;
}

/** Decodes a backend analysis as `MeetingAnalysisResult` does and maps it with `MeetingAnalysisResultDTOBuilder.build`. Throws `AnalysisDecodeError` for a payload the Swift decoder would reject. */
export function buildAnalysisResultDto(raw: unknown, filename: string | null, transcript: TranscriptLineDto[] = []): MeetingAnalysisResultDto {
  const r = record(raw, 'analysis');
  const p = 'analysis';
  const modesAnalyzed = optStringArray(r, 'modes_analyzed', p);
  if (modesAnalyzed === null) throw new AnalysisDecodeError('analysis.modes_analyzed is missing');
  const transcriptDuration = reqNumber(r, 'transcript_duration', p);
  const processingTime = reqNumber(r, 'processing_time', p);
  const speakerCount = reqNumber(r, 'speaker_count', p);
  if (!Number.isInteger(speakerCount)) throw new AnalysisDecodeError('analysis.speaker_count is not an integer');
  return {
    meetingId: optString(r, 'meeting_id', p),
    filename,
    analyzedAt: reqString(r, 'analyzed_at', p),
    modelUsed: reqString(r, 'model_used', p),
    requestedModes: optStringArray(r, 'requested_modes', p),
    modesAnalyzed,
    failedModes: optArray(r, 'failed_modes', p, (f, path) => ({
      mode: reqString(f, 'mode', path),
      category: reqString(f, 'category', path),
      message: reqString(f, 'message', path),
      retryable: reqBool(f, 'retryable', path),
      refusalCategory: optString(f, 'refusal_category', path),
      refusalExplanation: optString(f, 'refusal_explanation', path),
    })),
    safetyOmissions: optArray(r, 'safety_omissions', p, (o, path) => {
      const segmentCount = reqNumber(o, 'segment_count', path);
      return {
        mode: reqString(o, 'mode', path),
        startTimestamp: reqNumber(o, 'start_timestamp', path),
        endTimestamp: reqNumber(o, 'end_timestamp', path),
        segmentCount,
        provider: reqString(o, 'provider', path),
        refusalCategory: optString(o, 'refusal_category', path),
        refusalExplanation: optString(o, 'refusal_explanation', path),
        recovery: reqString(o, 'recovery', path),
      };
    }),
    customInstructions: optString(r, 'custom_instructions', p),
    actionItems: optArray(r, 'action_items', p, (a, path) => ({
      id: randomUUID(),
      task: reqString(a, 'task', path),
      assignedTo: optString(a, 'assigned_to', path),
      deadline: optString(a, 'deadline', path),
      priority: optString(a, 'priority', path),
      context: reqString(a, 'context', path),
      timestamp: reqNumber(a, 'timestamp', path),
      speaker: optString(a, 'speaker', path),
    })),
    suggestedActions: optArray(r, 'suggested_actions', p, decodeProposal),
    summary: optString(r, 'summary', p),
    decisions: optArray(r, 'decisions', p, (d, path) => ({
      id: randomUUID(),
      decision: reqString(d, 'decision', path),
      rationale: optString(d, 'rationale', path),
      decidedBy: optString(d, 'decided_by', path),
      timestamp: reqNumber(d, 'timestamp', path),
      context: reqString(d, 'context', path),
      impact: optString(d, 'impact', path),
    })),
    questionsAnswers: optArray(r, 'questions_answers', p, (q, path) => ({
      id: randomUUID(),
      question: reqString(q, 'question', path),
      answer: reqString(q, 'answer', path),
      asker: optString(q, 'asker', path),
      responder: optString(q, 'responder', path),
      timestamp: reqNumber(q, 'timestamp', path),
      context: reqString(q, 'context', path),
      resolved: reqBool(q, 'resolved', path),
    })),
    sentimentAnalysis: decodeSentiment(r.sentiment_analysis, `${p}.sentiment_analysis`),
    customAnalysis: optString(r, 'custom_analysis', p),
    transcriptDuration,
    speakerCount,
    processingTime,
    meetingName: optString(r, 'meeting_name', p),
    meetingPurpose: optString(r, 'meeting_purpose', p),
    participants: optStringArray(r, 'participants', p),
    meetingStartTime: validMeetingStartTime(r.meeting_start_time),
    formattedDuration: formattedAnalysisDuration(transcriptDuration),
    formattedProcessingTime: formattedProcessingTime(processingTime),
    transcript: transcript.length === 0 ? null : transcript,
  };
}

/** `AnalysisMetadataEntry` plus its `modesDisplay` and `shortModelName`. Entries that do not decode are dropped. */
export function mapAnalysisHistory(raw: unknown): JsonRecord[] {
  if (!Array.isArray(raw)) return [];
  const entries: JsonRecord[] = [];
  for (const value of raw) {
    const entry = value && typeof value === 'object' ? (value as JsonRecord) : null;
    if (!entry || typeof entry.timestamp !== 'string' || typeof entry.filename !== 'string' || typeof entry.model_used !== 'string') continue;
    if (!Array.isArray(entry.modes) || entry.modes.some((m) => typeof m !== 'string')) continue;
    const modes = entry.modes as string[];
    const modelUsed = entry.model_used;
    const parts = modelUsed.split('-');
    entries.push({
      timestamp: entry.timestamp,
      filename: entry.filename,
      modes,
      modelUsed,
      modesDisplay: modes.map(historyModeDisplayName).join(', '),
      shortModelName: parts.length > 1 ? parts.slice(-2).join('-') : modelUsed,
    });
  }
  return entries.sort((a, b) => (String(b.timestamp) > String(a.timestamp) ? 1 : String(b.timestamp) < String(a.timestamp) ? -1 : 0));
}

/** `AnalysisMetadataEntry.modesDisplay`'s per-mode names, with `String.capitalized` for any other mode. */
function historyModeDisplayName(mode: string): string {
  switch (mode) {
    case 'action_items':
      return 'Action Items';
    case 'summary':
      return 'Summary';
    case 'decisions':
      return 'Decisions';
    case 'questions_answers':
      return 'Q&A';
    case 'sentiment_analysis':
      return 'Sentiment';
    case 'custom_analysis':
      return 'Custom';
    default:
      return mode.replace(/\S+/g, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase());
  }
}
