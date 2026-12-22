import { randomUUID } from 'node:crypto';
import type { MeetingSession } from './meetingSession';
import { endsAtSentenceBoundary, joinTranscriptFragments, LIVE_SENTENCE_BREAK_MIN_WORDS, normalizeWhitespace, type AudioSource, type TranscriptionLine } from './meetingTranscript';

type JsonRecord = Record<string, unknown>;

const GLOBAL_LINE_BREAK_MS = 1_500;
const TRANSCRIPTION_STATES = ['loadingModels', 'idle', 'listening', 'transcribing'] as const;
export const LIVE_TRANSCRIPTION_UNAVAILABLE_STATUS = 'live_transcription_unavailable';
export const RECORDING_ONLY_STATUS = 'recording_only';

export interface LiveTranscriptionResponse {
  lines: TranscriptionLine[];
  state: string | null;
  accumulatedDuration: number | null;
  triggerReason: string | null;
  status: string | null;
  detail: string | null;
}

const optionalString = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const optionalNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function liveSpeakerId(raw: unknown): string | null {
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return `speaker${raw - 1}`;
  return null;
}

/** `TranscriptionLine.init(from:)`: a fresh local id, and a numeric speaker turned into `speakerN`. */
function decodeLine(raw: unknown): TranscriptionLine | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as JsonRecord;
  if (typeof record.text !== 'string') return null;
  const source = record.source === 'Microphone' || record.source === 'SystemAudio' ? (record.source as AudioSource) : null;
  return {
    id: randomUUID(),
    text: record.text,
    speakerId: liveSpeakerId(record.speaker),
    isInterim: record.is_interim === true,
    start: optionalString(record.start),
    end: optionalString(record.end),
    diff: optionalNumber(record.diff),
    timelineStartSeconds: optionalNumber(record.timeline_start_seconds),
    timelineEndSeconds: optionalNumber(record.timeline_end_seconds),
    source,
    lineComplete: record.line_complete === true,
  };
}

/** Decodes a frame the way `LiveTranscriptionResponse` does, or returns null for anything else (acknowledgments, malformed frames). */
export function decodeLiveTranscriptionResponse(text: string): LiveTranscriptionResponse | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as JsonRecord;
  if (!Array.isArray(record.lines)) return null;
  if (typeof record.remaining_time_transcription !== 'number' || typeof record.remaining_time_diarization !== 'number') return null;
  const lines: TranscriptionLine[] = [];
  for (const entry of record.lines) {
    const line = decodeLine(entry);
    if (!line) return null;
    lines.push(line);
  }
  return {
    lines,
    state: optionalString(record.state),
    accumulatedDuration: optionalNumber(record.accumulated_duration),
    triggerReason: optionalString(record.trigger_reason),
    status: optionalString(record.status),
    detail: optionalString(record.detail),
  };
}

/** Port of `+LiveLineMerge` and `startGlobalLineBreakTimer`: folds live lines into the per-source buffers and closes in-progress lines after 1.5 s of silence from every source. */
export class MeetingLiveLineMerger {
  private lineBreakTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly session: MeetingSession,
    private readonly updateCombinedTranscript: () => void,
  ) {}

  cancelLineBreakTimer(): void {
    if (this.lineBreakTimer) clearTimeout(this.lineBreakTimer);
    this.lineBreakTimer = null;
  }

  /** Applies the event-driven state fields every live frame carries. */
  applyResponseState(response: LiveTranscriptionResponse): void {
    const vm = this.session.vm;
    if (response.state && (TRANSCRIPTION_STATES as readonly string[]).includes(response.state)) vm.transcriptionState = response.state as (typeof TRANSCRIPTION_STATES)[number];
    if (response.accumulatedDuration !== null) vm.accumulatedDuration = response.accumulatedDuration;
    if (response.triggerReason !== null) vm.lastTriggerReason = response.triggerReason;
  }

  appendLiveLines(lines: TranscriptionLine[], source: AudioSource): void {
    if (lines.length === 0) return;
    this.cancelLineBreakTimer();
    const key = source === 'Microphone' ? 'microphoneTranscript' : 'systemAudioTranscript';
    const buffer = [...this.session.vm[key]];
    for (const line of lines) this.appendOne(buffer, line, source);
    this.session.vm[key] = buffer;
    this.startLineBreakTimer();
    this.updateCombinedTranscript();
  }

  private appendOne(buffer: TranscriptionLine[], line: TranscriptionLine, source: AudioSource): void {
    const last = buffer[buffer.length - 1];
    if (last && !last.lineComplete) {
      const text = normalizeWhitespace(joinTranscriptFragments(last.text, line.text));
      buffer[buffer.length - 1] = { ...last, text, lineComplete: line.lineComplete || endsAtSentenceBoundary(text, LIVE_SENTENCE_BREAK_MIN_WORDS), source };
      return;
    }
    const started = this.startedLine(line, source);
    started.lineComplete = started.lineComplete || endsAtSentenceBoundary(started.text, LIVE_SENTENCE_BREAK_MIN_WORDS);
    buffer.push(started);
  }

  /** Anchors the line at the backend's own stream position plus the resumed part's offset. */
  private startedLine(line: TranscriptionLine, source: AudioSource): TranscriptionLine {
    if (line.timelineStartSeconds === null) return { ...line, source };
    const offset = this.session.vm.resumeTimelineOffsetSeconds;
    const elapsed = Math.max(0, line.timelineStartSeconds + offset);
    const backendEnd = line.timelineEndSeconds ?? line.timelineStartSeconds;
    return { ...line, timelineStartSeconds: elapsed, timelineEndSeconds: Math.max(elapsed, backendEnd + offset), source };
  }

  private startLineBreakTimer(): void {
    this.lineBreakTimer = setTimeout(() => {
      this.lineBreakTimer = null;
      if (this.session.isDisposed) return;
      const vm = this.session.vm;
      const close = (lines: TranscriptionLine[]): TranscriptionLine[] | null => {
        const last = lines[lines.length - 1];
        if (!last || last.lineComplete) return null;
        return [...lines.slice(0, -1), { ...last, lineComplete: true, text: normalizeWhitespace(last.text) }];
      };
      const microphone = close(vm.microphoneTranscript);
      if (microphone) vm.microphoneTranscript = microphone;
      const systemAudio = close(vm.systemAudioTranscript);
      if (systemAudio) vm.systemAudioTranscript = systemAudio;
      this.updateCombinedTranscript();
    }, GLOBAL_LINE_BREAK_MS);
  }
}
