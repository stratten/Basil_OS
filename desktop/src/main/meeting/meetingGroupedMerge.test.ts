import { describe, expect, it } from 'vitest';
import { combineTranscripts, mergeGroupedTranscript, parseTimeString, type AudioSource, type GroupedMemberInput, type TranscriptionLine } from './meetingTranscript';

/** Vectors from Swift's `GroupedTranscriptMergeTests`, shaped on a real resumed session: part 0 mic 10.6 to 2124, part 0 system 1 to 585, part 1 mic 2124 to 2572, part 1 system 2125 to 2585. */
let lineCounter = 0;
function line(start: number, end: number, text: string, source: AudioSource): TranscriptionLine {
  lineCounter += 1;
  return {
    id: `line-${lineCounter}`,
    text,
    speakerId: null,
    isInterim: false,
    start: start.toFixed(2),
    end: end.toFixed(2),
    diff: end - start,
    timelineStartSeconds: start,
    timelineEndSeconds: end,
    source,
    lineComplete: true,
  };
}

function member(source: AudioSource, part: number, startOffsetSeconds: number | null, lines: TranscriptionLine[]): GroupedMemberInput {
  return { source, recordingPartIndex: part, startMs: startOffsetSeconds === null ? null : startOffsetSeconds * 1000, lines };
}

describe('mergeGroupedTranscript', () => {
  it('keeps every part of a resumed four-member session', () => {
    const merged = mergeGroupedTranscript([
      member('Microphone', 0, 0, [line(10.6, 600, 'p0 mic a', 'Microphone'), line(600, 2124, 'p0 mic b', 'Microphone')]),
      member('SystemAudio', 0, 0, [line(1, 585, 'p0 sys', 'SystemAudio')]),
      member('Microphone', 1, 2124, [line(2124.1, 2572.1, 'p1 mic', 'Microphone')]),
      member('SystemAudio', 1, 2124, [line(2125, 2585, 'p1 sys', 'SystemAudio')]),
    ]);
    expect(merged.microphone.map((entry) => entry.text)).toEqual(['p0 mic a', 'p0 mic b', 'p1 mic']);
    expect(merged.systemAudio.map((entry) => entry.text)).toEqual(['p0 sys', 'p1 sys']);
  });

  it('does not add the resume offset a second time', () => {
    const merged = mergeGroupedTranscript([
      member('Microphone', 0, 0, [line(10.6, 2124, 'p0', 'Microphone')]),
      member('Microphone', 1, 2124, [line(2124.1, 2572.1, 'p1', 'Microphone')]),
    ]);
    expect(merged.microphone[1]?.timelineStartSeconds).toBeCloseTo(2124.1, 3);
  });

  it('shifts a track that started later within its part by its skew', () => {
    const merged = mergeGroupedTranscript([
      member('Microphone', 0, 0, [line(10, 20, 'mic', 'Microphone')]),
      member('SystemAudio', 0, 3, [line(5, 9, 'sys', 'SystemAudio')]),
    ]);
    expect(merged.microphone[0]?.timelineStartSeconds).toBeCloseTo(10, 3);
    expect(merged.systemAudio[0]?.timelineStartSeconds).toBeCloseTo(8, 3);
    expect(merged.systemAudio[0]?.timelineEndSeconds).toBeCloseTo(12, 3);
  });

  it('leaves synchronized and undated members unchanged', () => {
    const merged = mergeGroupedTranscript([
      member('Microphone', 0, 0, [line(10, 20, 'mic', 'Microphone')]),
      member('SystemAudio', 0, 0, [line(12, 22, 'sys', 'SystemAudio')]),
    ]);
    expect(merged.microphone[0]?.timelineStartSeconds).toBeCloseTo(10, 3);
    expect(merged.systemAudio[0]?.timelineStartSeconds).toBeCloseTo(12, 3);
    const undated = mergeGroupedTranscript([member('Microphone', 0, null, [line(10, 20, 'mic', 'Microphone')])]);
    expect(undated.microphone[0]?.timelineStartSeconds).toBeCloseTo(10, 3);
  });
});

describe('parseTimeString', () => {
  it('reads the backend time formats', () => {
    expect(parseTimeString('0:02:05')).toBe(125);
    expect(parseTimeString('02:05')).toBe(125);
    expect(parseTimeString('5.5')).toBe(5.5);
    expect(parseTimeString('abc')).toBeNull();
    expect(parseTimeString(null)).toBeNull();
  });
});

describe('combineTranscripts', () => {
  it('interleaves both tracks by timeline and keeps undated lines last in order', () => {
    const undated = { ...line(0, 0, 'undated', 'Microphone'), start: null, timelineStartSeconds: null };
    const ordered = combineTranscripts(
      [line(5, 6, 'mic 5', 'Microphone'), undated, line(20, 21, 'mic 20', 'Microphone')],
      [line(10, 11, 'sys 10', 'SystemAudio')],
    );
    expect(ordered.map((entry) => entry.text)).toEqual(['mic 5', 'sys 10', 'mic 20', 'undated']);
  });

  it('sorts a resumed live line stamped with its offset after the retained history', () => {
    const retained = line(2124, 2124, 'history tail', 'Microphone');
    const live = { ...line(2129, 2130, 'resumed', 'Microphone'), start: '0:00:05' };
    expect(combineTranscripts([live, retained], []).map((entry) => entry.text)).toEqual(['history tail', 'resumed']);
  });
});
