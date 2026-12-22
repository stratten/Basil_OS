import { randomUUID } from 'node:crypto';

export type AudioSource = 'Microphone' | 'SystemAudio';

/** `TranscriptionLine`. */
export interface TranscriptionLine {
  id: string;
  text: string;
  speakerId: string | null;
  isInterim: boolean;
  start: string | null;
  end: string | null;
  diff: number | null;
  timelineStartSeconds: number | null;
  timelineEndSeconds: number | null;
  source: AudioSource | null;
  lineComplete: boolean;
}

/** `TranscriptLineDTO`. */
export interface TranscriptLineDto {
  id: string;
  text: string;
  speakerId: string | null;
  isInterim: boolean;
  displayStart: string | null;
  timelineStartSeconds: number | null;
  timelineEndSeconds: number | null;
  source: AudioSource | null;
  lineComplete: boolean;
}

/** `LiveTranscriptionViewModel.liveSentenceBreakMinWords`. */
export const LIVE_SENTENCE_BREAK_MIN_WORDS = 5;
/** `reloadCoalesceSilenceGapSeconds`. */
export const RELOAD_COALESCE_SILENCE_GAP_SECONDS = 2.0;

/** `normalizeWhitespace`: collapses runs of spaces, drops spaces before closing punctuation and after opening brackets, and puts one space after punctuation that is followed by a letter or digit. */
export function normalizeWhitespace(text: string): string {
  return text
    .replace(/ {2,}/g, ' ')
    .replace(/ +([,.!?;:)\]}])/g, '$1')
    .replace(/([,.!?;:])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([([{]) +/g, '$1')
    .replace(/^[ \t]+|[ \t]+$/g, '');
}

const ATTACHES_TO_PREVIOUS = new Set([',', '.', ';', ':', '!', '?', ')', ']', '}', '%']);

/** `TranscriptFragmentJoin.join`. */
export function joinTranscriptFragments(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  const leftLast = left[left.length - 1];
  const rightFirst = right[0];
  if (/\s/.test(leftLast) || /\s/.test(rightFirst) || ATTACHES_TO_PREVIOUS.has(rightFirst)) return left + right;
  return `${left} ${right}`;
}

const TERMINATORS = new Set(['.', '!', '?']);
const TRAILING_CLOSERS = new Set(['"', "'", ')', ']', '\u201D', '\u2019', '\u00BB']);

/** `TranscriptSentenceBreak.endsAtSentenceBoundary`. */
export function endsAtSentenceBoundary(text: string, minWords: number): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const chars = Array.from(trimmed);
  while (chars.length > 0 && TRAILING_CLOSERS.has(chars[chars.length - 1])) chars.pop();
  const terminator = chars[chars.length - 1];
  if (!terminator || !TERMINATORS.has(terminator)) return false;
  if (terminator === '.' && chars.length >= 2) {
    const preceding = chars[chars.length - 2];
    if (/\p{N}/u.test(preceding)) return false;
    if (/\p{Lu}/u.test(preceding)) {
      const isLoneCapital = chars.length === 2 || !/\p{L}/u.test(chars[chars.length - 3]);
      if (isLoneCapital) return false;
    }
  }
  return trimmed.split(/\s+/).filter(Boolean).length >= minWords;
}

function diffSeconds(start: number | null, end: number | null): number | null {
  return start === null || end === null ? null : end - start;
}

/** `TranscriptSegmentCoalescer.coalesce`. */
export function coalesceTranscriptSegments(
  lines: TranscriptionLine[],
  minWords: number = LIVE_SENTENCE_BREAK_MIN_WORDS,
  silenceGapSeconds: number = RELOAD_COALESCE_SILENCE_GAP_SECONDS,
): TranscriptionLine[] {
  if (lines.length === 0) return [];
  const closed = (line: TranscriptionLine): TranscriptionLine => ({ ...line, text: normalizeWhitespace(line.text), isInterim: false, lineComplete: true });
  const result: TranscriptionLine[] = [];
  let current = lines[0];
  for (const next of lines.slice(1)) {
    const gap = (next.timelineStartSeconds ?? current.timelineEndSeconds ?? 0) - (current.timelineEndSeconds ?? next.timelineStartSeconds ?? 0);
    const speakerChanged = next.speakerId !== current.speakerId;
    if (endsAtSentenceBoundary(current.text, minWords) || gap > silenceGapSeconds || speakerChanged) {
      result.push(closed(current));
      current = next;
    } else {
      const startSeconds = current.timelineStartSeconds ?? next.timelineStartSeconds;
      const endSeconds = next.timelineEndSeconds ?? current.timelineEndSeconds;
      current = {
        ...current,
        text: normalizeWhitespace(`${current.text} ${next.text}`),
        isInterim: false,
        end: next.end,
        diff: diffSeconds(startSeconds, endSeconds),
        timelineStartSeconds: startSeconds,
        timelineEndSeconds: endSeconds,
        lineComplete: true,
      };
    }
  }
  result.push(closed(current));
  return result;
}

/** `GroupedTranscriptMerge.parseTimeString`: "H:MM:SS", "MM:SS", or "SS(.fff)". */
export function parseTimeString(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null;
  const parts = value.split(':');
  const nums = parts.map((part) => (part.trim() === '' ? Number.NaN : Number(part)));
  if (nums.length === 0 || nums.some((n) => !Number.isFinite(n))) return null;
  if (nums.length === 3) return nums[0] * 3600 + nums[1] * 60 + nums[2];
  if (nums.length === 2) return nums[0] * 60 + nums[1];
  if (nums.length === 1) return nums[0];
  return null;
}

/** `DateFormattingUtils.parseInternetDateTime`: ISO-8601 with or without fractional seconds. Returns epoch milliseconds. */
export function parseInternetDateTime(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || !value) return null;
  const normalized = value.replace(/(\.\d{3})\d+/, '$1');
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

export interface GroupedMemberInput {
  source: AudioSource;
  recordingPartIndex: number;
  startMs: number | null;
  lines: TranscriptionLine[];
}

/** `GroupedTranscriptMerge.merge`: every part is kept, and only the intra-part cross-track skew is applied. */
export function mergeGroupedTranscript(members: GroupedMemberInput[]): { microphone: TranscriptionLine[]; systemAudio: TranscriptionLine[] } {
  const partOrigin = new Map<number, number>();
  for (const member of members) {
    if (member.startMs === null) continue;
    const existing = partOrigin.get(member.recordingPartIndex);
    if (existing === undefined || member.startMs < existing) partOrigin.set(member.recordingPartIndex, member.startMs);
  }
  const microphone: TranscriptionLine[] = [];
  const systemAudio: TranscriptionLine[] = [];
  for (const member of members) {
    const origin = partOrigin.get(member.recordingPartIndex);
    const skew = member.startMs !== null && origin !== undefined ? Math.max(0, (member.startMs - origin) / 1000) : 0;
    const shifted =
      skew === 0
        ? member.lines
        : member.lines.map((line) => {
            const start = line.timelineStartSeconds === null ? null : line.timelineStartSeconds + skew;
            const end = line.timelineEndSeconds === null ? null : line.timelineEndSeconds + skew;
            return {
              ...line,
              start: start === null ? line.start : start.toFixed(2),
              end: end === null ? line.end : end.toFixed(2),
              timelineStartSeconds: start,
              timelineEndSeconds: end,
            };
          });
    (member.source === 'Microphone' ? microphone : systemAudio).push(...shifted);
  }
  return { microphone, systemAudio };
}

/** `timeStringToSeconds` in the combined-transcript sort: unparseable parts are skipped, and anything else is 0. */
function legacySortSeconds(value: string): number {
  const nums = value.split(':').map(Number).filter((n) => Number.isFinite(n));
  if (nums.length === 3) return nums[0] * 3600 + nums[1] * 60 + nums[2];
  if (nums.length === 2) return nums[0] * 60 + nums[1];
  if (nums.length === 1) return nums[0];
  return 0;
}

/** `updateCombinedTranscript`: a stable sort by timeline seconds, then by the legacy start string; lines with no time keep their order at the end. */
export function combineTranscripts(microphone: TranscriptionLine[], systemAudio: TranscriptionLine[]): TranscriptionLine[] {
  const sortSeconds = (line: TranscriptionLine): number | null =>
    line.timelineStartSeconds ?? (line.start !== null ? legacySortSeconds(line.start) : null);
  return [...microphone, ...systemAudio]
    .map((line, offset) => ({ line, offset, seconds: sortSeconds(line) }))
    .sort((a, b) => {
      if (a.seconds !== null && b.seconds !== null) return a.seconds === b.seconds ? a.offset - b.offset : a.seconds - b.seconds;
      if (a.seconds !== null) return -1;
      if (b.seconds !== null) return 1;
      return a.offset - b.offset;
    })
    .map((entry) => entry.line);
}

/** `BackendTranscriptSegment.SpeakerValue.stringValue`. */
export function speakerStringValue(raw: unknown): string | null {
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' && Number.isInteger(raw)) return raw >= 0 ? `Speaker ${raw + 1}` : null;
  return null;
}

/** `transcriptionLines(from:source:startOffset:isPostProcessed:)`: segments that fail to decode are dropped, as the Swift decode would reject the whole transcript only for a malformed envelope. */
export function linesFromBackendTranscript(transcript: unknown, source: AudioSource, isPostProcessed: boolean, startOffset = 0): TranscriptionLine[] {
  const segments = (transcript && typeof transcript === 'object' ? (transcript as { segments?: unknown }).segments : null) ?? [];
  if (!Array.isArray(segments)) return [];
  const raw: TranscriptionLine[] = [];
  for (const entry of segments) {
    const segment = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    if (!segment || typeof segment.start !== 'number' || typeof segment.end !== 'number' || typeof segment.text !== 'string') continue;
    const timelineStart = segment.start + startOffset;
    const timelineEnd = segment.end + startOffset;
    raw.push({
      id: randomUUID(),
      text: segment.text,
      speakerId: speakerStringValue(segment.speaker),
      isInterim: segment.is_interim === true,
      start: timelineStart.toFixed(2),
      end: timelineEnd.toFixed(2),
      diff: segment.end - segment.start,
      timelineStartSeconds: timelineStart,
      timelineEndSeconds: timelineEnd,
      source,
      lineComplete: true,
    });
  }
  return isPostProcessed ? raw : coalesceTranscriptSegments(raw);
}

/** `TranscriptionLine.formatElapsedSeconds`. */
export function formatElapsedSeconds(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
}

/** `MeetingBridgePublisher.buildTranscript`. */
export function transcriptLineDto(line: TranscriptionLine): TranscriptLineDto {
  return {
    id: line.id,
    text: line.text,
    speakerId: line.speakerId,
    isInterim: line.isInterim,
    displayStart: line.timelineStartSeconds !== null ? formatElapsedSeconds(line.timelineStartSeconds) : line.start,
    timelineStartSeconds: line.timelineStartSeconds,
    timelineEndSeconds: line.timelineEndSeconds,
    source: line.source,
    lineComplete: line.lineComplete,
  };
}
