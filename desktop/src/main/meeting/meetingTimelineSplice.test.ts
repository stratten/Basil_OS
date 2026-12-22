import { describe, expect, it } from 'vitest';
import { MeetingAutoEnd } from './meetingRecordingSession';
import { MeetingSession } from './meetingSession';
import {
  aggregateProgress,
  deterministicSegmentId,
  linesFromPostProcessingSegments,
  nextCheckpointEnd,
  parseElapsedString,
  planOnStopWindow,
  postProcessingPlan,
  spliceByRange,
} from './meetingTimelineSplice';
import type { TranscriptionLine } from './meetingTranscript';

const line = (id: string, start: number | null, end: number | null): TranscriptionLine => ({
  id,
  text: id,
  speakerId: null,
  isInterim: false,
  start: null,
  end: null,
  diff: null,
  timelineStartSeconds: start,
  timelineEndSeconds: end,
  source: 'Microphone',
  lineComplete: true,
});

const quietSession = () => new MeetingSession(false, { changed: () => {}, transcriptChanged: () => {}, meterChanged: () => {} });

describe('windowed re-transcription timeline', () => {
  it('reports a checkpoint only once a whole new interval has elapsed', () => {
    expect(nextCheckpointEnd(0, 600, 0)).toBeNull();
    expect(nextCheckpointEnd(599, 600, 0)).toBeNull();
    expect(nextCheckpointEnd(601, 600, 0)).toBe(600);
    expect(nextCheckpointEnd(1100, 600, 600)).toBeNull();
    expect(nextCheckpointEnd(1300, 600, 600)).toBe(1200);
    expect(nextCheckpointEnd(100, 0, 0)).toBeNull();
  });

  it('re-transcribes only the tail after the last checkpoint on stop', () => {
    expect(planOnStopWindow(true, 600, 900)).toEqual({ start: 600, end: 900 });
    expect(planOnStopWindow(false, 600, 900)).toEqual({ start: 0, end: 900 });
    expect(planOnStopWindow(true, 0, 900)).toEqual({ start: 0, end: 900 });
    expect(planOnStopWindow(true, 1200, 900)).toEqual({ start: 900, end: 900 });
    expect(planOnStopWindow(true, 600, 0)).toEqual({ start: 0, end: 0 });
  });

  it('replaces overlapping lines, keeps unpositioned ones, and sorts by the timeline', () => {
    const existing = [line('a', 0, 5), line('b', 8, 12), line('c', 20, 25), line('loose', null, null)];
    const replacement = [line('new', 6, 15)];
    const result = spliceByRange(existing, replacement, 6, 15).map((entry) => entry.id);
    expect(result).toEqual(['a', 'new', 'c', 'loose']);
    expect(spliceByRange([], [], 0, 10)).toEqual([]);
  });

  it('parses elapsed strings and rejects malformed ones', () => {
    expect(parseElapsedString('01:02')).toBe(62);
    expect(parseElapsedString('1:00:05')).toBe(3605);
    expect(parseElapsedString('abc')).toBeNull();
  });

  it('maps backend segments onto the session timeline with stable ids', () => {
    const lines = linesFromPostProcessingSegments(
      [
        { start: 1.5, end: 3.25, text: 'Hello', speaker: 'Speaker 2' },
        { start: 4, end: 5, text: 'No speaker' },
        { start: 'bad', end: 5, text: 'dropped' },
        null,
      ],
      'SystemAudio',
      600,
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ speakerId: 'speaker1', start: '601.50', end: '603.25', timelineStartSeconds: 601.5, diff: 1.75, source: 'SystemAudio' });
    expect(lines[0].id).toBe(deterministicSegmentId('SystemAudio', 601.5, 603.25, 'speaker1'));
    expect(lines[1].speakerId).toBe('speaker0');
    expect(deterministicSegmentId('Microphone', 1, 2, null)).toBe('post-Microphone-1000-2000-speakerless');
    expect(deterministicSegmentId('Microphone', 1, 2, '  Ünï cödé!! ')).toBe('post-Microphone-1000-2000-ünï-cödé');
  });

  it('never lets aggregate progress move backwards or past complete', () => {
    expect(aggregateProgress(0, 30, 120, 0, 0)).toBe(0.25);
    expect(aggregateProgress(0, 10, 120, 0.5, 0)).toBe(0.5);
    expect(aggregateProgress(120, 60, 120, 0, 0)).toBe(1);
    expect(aggregateProgress(0, 0, 0, 0, 1.7)).toBe(1);
  });

  it('orders automatic re-transcription and analysis by the chosen timing', () => {
    expect(postProcessingPlan(true, true, 'after')).toEqual(['retranscribe', 'analyze']);
    expect(postProcessingPlan(true, true, 'before')).toEqual(['analyze', 'retranscribe']);
    expect(postProcessingPlan(true, false, 'before')).toEqual(['retranscribe']);
    expect(postProcessingPlan(false, true, 'after')).toEqual(['analyze']);
    expect(postProcessingPlan(false, false, 'after')).toEqual([]);
  });
});

describe('meeting auto-end', () => {
  it('binds a waiting recording to exactly one probed call app', () => {
    const session = quietSession();
    const autoEnd = new MeetingAutoEnd(session);
    session.vm.isRecording = true;
    session.vm.isAwaitingAutoEndSource = true;
    expect(autoEnd.adoptSourceFromProbe(['us.zoom.xos', 'com.microsoft.teams2'])).toBe(false);
    expect(autoEnd.adoptSourceFromProbe(['us.zoom.xos', 'us.zoom.xos', ''])).toBe(true);
    expect(session.vm.autoStartedBundleId).toBe('us.zoom.xos');
    expect(session.vm.isAwaitingAutoEndSource).toBe(false);
    expect(autoEnd.adoptSource('com.microsoft.teams2')).toBe(false);
  });

  it('finalizes and counts down only for the bound app, and a dismissal stops both', () => {
    const session = quietSession();
    const autoEnd = new MeetingAutoEnd(session);
    session.vm.isRecording = true;
    session.vm.autoStartedBundleId = 'us.zoom.xos';
    expect(autoEnd.shouldFinalize('com.other')).toBe(false);
    expect(autoEnd.shouldFinalize('us.zoom.xos')).toBe(true);
    autoEnd.beginCountdown('com.other', 1_000, 30);
    expect(session.vm.autoEndCountdown).toBeNull();
    autoEnd.beginCountdown('us.zoom.xos', 1_000, 0);
    expect(session.vm.autoEndCountdown).toBeNull();
    autoEnd.beginCountdown('us.zoom.xos', 1_000, 30);
    expect(session.vm.autoEndCountdown).toEqual({ deadlineEpochMs: 1_000, totalSeconds: 30 });
    autoEnd.endCountdown('com.other');
    expect(session.vm.autoEndCountdown).not.toBeNull();
    autoEnd.dismiss();
    expect(session.vm.autoEndCountdown).toBeNull();
    expect(autoEnd.shouldFinalize('us.zoom.xos')).toBe(false);
  });
});
