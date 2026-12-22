import type { AudioSource, TranscriptionLine } from './meetingTranscript';

/** `AudioSource.displayName`. */
export function audioSourceDisplayName(source: AudioSource): string {
  return source === 'Microphone' ? 'Microphone' : 'System Audio';
}

/** `TranscriptTimelineSplice.parseTimeString`: "H:MM:SS", "MM:SS", or "SS". */
export function parseElapsedString(value: string): number | null {
  const parts = value
    .split(':')
    .filter((part) => part !== '')
    .map(Number)
    .filter((part) => Number.isFinite(part));
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return null;
}

export function lineStartSeconds(line: TranscriptionLine): number | null {
  return line.timelineStartSeconds ?? (line.start !== null ? parseElapsedString(line.start) : null);
}

export function lineEndSeconds(line: TranscriptionLine): number | null {
  return line.timelineEndSeconds ?? (line.end !== null ? parseElapsedString(line.end) : null);
}

/** `nextCheckpointEnd`: the last whole-interval boundary past `lastCheckpoint`, or null when no full interval of new audio has elapsed. */
export function nextCheckpointEnd(elapsed: number, interval: number, lastCheckpoint: number): number | null {
  if (interval <= 0 || elapsed <= 0) return null;
  const boundary = Math.floor(elapsed / interval) * interval;
  if (boundary <= lastCheckpoint + 1e-6) return null;
  return Math.round(boundary * 1000) / 1000;
}

/** `planOnStopWindow`. */
export function planOnStopWindow(thresholdsEnabled: boolean, lastCheckpoint: number, total: number): { start: number; end: number } {
  if (total <= 0) return { start: 0, end: 0 };
  if (thresholdsEnabled && lastCheckpoint > 0) return { start: Math.min(Math.max(0, lastCheckpoint), total), end: total };
  return { start: 0, end: total };
}

function sortByTimeline(lines: TranscriptionLine[]): TranscriptionLine[] {
  return lines
    .map((line, offset) => ({ line, offset, seconds: lineStartSeconds(line) }))
    .sort((a, b) => {
      if (a.seconds !== null && b.seconds !== null) return a.seconds === b.seconds ? a.offset - b.offset : a.seconds - b.seconds;
      if (a.seconds !== null) return -1;
      if (b.seconds !== null) return 1;
      return a.offset - b.offset;
    })
    .map((entry) => entry.line);
}

/** `spliceByRange`: replaces lines overlapping `[start, end)`; lines without a resolvable position are always kept. */
export function spliceByRange(existing: TranscriptionLine[], newLines: TranscriptionLine[], start: number, end: number): TranscriptionLine[] {
  const kept = existing.filter((line) => {
    const lineStart = lineStartSeconds(line);
    if (lineStart === null) return true;
    const lineEnd = lineEndSeconds(line) ?? lineStart;
    return !(lineEnd > start && lineStart < end);
  });
  return sortByTimeline([...kept, ...newLines]);
}

function normalizedIdComponent(value: string): string {
  const mapped = [...value.trim().toLowerCase()].map((character) => (/[\p{L}\p{N}_-]/u.test(character) ? character : '-')).join('');
  const component = mapped.replace(/^[-_]+|[-_]+$/g, '');
  return component === '' ? 'unknown' : component;
}

/** `deterministicSegmentID`. */
export function deterministicSegmentId(source: AudioSource, timelineStartSeconds: number, timelineEndSeconds: number, speakerId: string | null): string {
  const startMs = Math.round(timelineStartSeconds * 1000);
  const endMs = Math.round(timelineEndSeconds * 1000);
  return `post-${source}-${startMs}-${endMs}-${normalizedIdComponent(speakerId ?? 'speakerless')}`;
}

/** `linesFromPostProcessingSegments`: backend segments shifted onto the session timeline. */
export function linesFromPostProcessingSegments(segments: unknown[], source: AudioSource, startOffset: number): TranscriptionLine[] {
  const lines: TranscriptionLine[] = [];
  for (const raw of segments) {
    if (!raw || typeof raw !== 'object') continue;
    const segment = raw as Record<string, unknown>;
    const { start, end, text } = segment;
    if (typeof start !== 'number' || typeof end !== 'number' || typeof text !== 'string') continue;
    const speaker = typeof segment.speaker === 'string' ? segment.speaker : 'Speaker 1';
    const last = speaker.split(' ').pop() ?? '';
    const speakerNumber = /^[+-]?\d+$/.test(last) ? Number(last) : NaN;
    const speakerId = Number.isInteger(speakerNumber) && speakerNumber > 0 ? `speaker${speakerNumber - 1}` : null;
    const timelineStart = start + startOffset;
    const timelineEnd = end + startOffset;
    lines.push({
      id: deterministicSegmentId(source, timelineStart, timelineEnd, speakerId),
      text,
      speakerId,
      isInterim: false,
      start: timelineStart.toFixed(2),
      end: timelineEnd.toFixed(2),
      diff: end - start,
      timelineStartSeconds: timelineStart,
      timelineEndSeconds: timelineEnd,
      source,
      lineComplete: false,
    });
  }
  return lines;
}

/** `PostProcessingProgressMath.aggregateProgress`. */
export function aggregateProgress(completedTrackSeconds: number, currentTrackSeconds: number, aggregateTotalSeconds: number, previous: number, fallbackPerTrack: number): number {
  if (aggregateTotalSeconds <= 0) return Math.min(1, Math.max(0, fallbackPerTrack));
  return Math.min(1, Math.max(previous, (completedTrackSeconds + currentTrackSeconds) / aggregateTotalSeconds));
}

/** `PostProcessingAutomation.plan`. */
export function postProcessingPlan(autoRetranscribe: boolean, autoAnalyze: boolean, timing: string): Array<'retranscribe' | 'analyze'> {
  if (autoRetranscribe && autoAnalyze) return timing === 'before' ? ['analyze', 'retranscribe'] : ['retranscribe', 'analyze'];
  if (autoRetranscribe) return ['retranscribe'];
  if (autoAnalyze) return ['analyze'];
  return [];
}
