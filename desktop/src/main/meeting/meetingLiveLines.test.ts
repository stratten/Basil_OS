import { afterEach, describe, expect, it } from 'vitest';
import type { MeetingSession } from './meetingSession';
import { decodeLiveTranscriptionResponse, MeetingLiveLineMerger } from './meetingLiveLines';
import type { TranscriptionLine } from './meetingTranscript';

/** Vectors from Swift's `LiveLineMergeTimelineAnchoringTests`. */
let counter = 0;
function makeLine(text: string, timelineStartSeconds: number | null, timelineEndSeconds: number | null = null, lineComplete = true): TranscriptionLine {
  counter += 1;
  return { id: `l${counter}`, text, speakerId: null, isInterim: false, start: null, end: null, diff: null, timelineStartSeconds, timelineEndSeconds, source: null, lineComplete };
}

const mergers: MeetingLiveLineMerger[] = [];
function makeMerger(resumeTimelineOffsetSeconds = 0) {
  const vm = { microphoneTranscript: [] as TranscriptionLine[], systemAudioTranscript: [] as TranscriptionLine[], resumeTimelineOffsetSeconds };
  const merger = new MeetingLiveLineMerger({ vm } as unknown as MeetingSession, () => {});
  mergers.push(merger);
  return { vm, merger };
}

afterEach(() => {
  for (const merger of mergers.splice(0)) merger.cancelLineBreakTimer();
});

describe('MeetingLiveLineMerger', () => {
  it('uses the backend position for a delayed first response', () => {
    const { vm, merger } = makeMerger();
    merger.appendLiveLines([makeLine('hello', 9.5, 9.8)], 'Microphone');
    expect(vm.microphoneTranscript.at(-1)).toMatchObject({ timelineStartSeconds: 9.5, timelineEndSeconds: 9.8 });
  });

  it('ignores receipt time when the backend catches up', () => {
    const { vm, merger } = makeMerger();
    merger.appendLiveLines([makeLine('first.', 8.0, 8.4)], 'Microphone');
    merger.appendLiveLines([makeLine('second.', 10.0, 10.4)], 'Microphone');
    expect(vm.microphoneTranscript.at(-1)).toMatchObject({ timelineStartSeconds: 10.0, timelineEndSeconds: 10.4 });
  });

  it('keeps each source at its own backend position', () => {
    const { vm, merger } = makeMerger();
    merger.appendLiveLines([makeLine('mic line', 4.9)], 'Microphone');
    merger.appendLiveLines([makeLine('system line', 3.0)], 'SystemAudio');
    expect(vm.microphoneTranscript.at(-1)?.timelineStartSeconds).toBe(4.9);
    expect(vm.systemAudioTranscript.at(-1)?.timelineStartSeconds).toBe(3.0);
  });

  it('adds the resume offset exactly once', () => {
    const { vm, merger } = makeMerger(120);
    merger.appendLiveLines([makeLine('resumed part line', 0.2)], 'Microphone');
    expect(vm.microphoneTranscript.at(-1)?.timelineStartSeconds).toBeCloseTo(120.2, 6);
  });

  it('passes a line without a backend position through with its source', () => {
    const { vm, merger } = makeMerger();
    merger.appendLiveLines([makeLine('no timeline info', null)], 'Microphone');
    expect(vm.microphoneTranscript.at(-1)).toMatchObject({ text: 'no timeline info', timelineStartSeconds: null, source: 'Microphone' });
  });

  it('does not run bare-word batches from a local engine together', () => {
    const { vm, merger } = makeMerger();
    merger.appendLiveLines([makeLine('thing to discuss, but', 1.0, 2.0, false)], 'Microphone');
    merger.appendLiveLines([makeLine('I made a decision', 2.0, 3.0, false)], 'Microphone');
    merger.appendLiveLines([makeLine('whatever', 4.0, 4.5, false)], 'SystemAudio');
    merger.appendLiveLines([makeLine('time', 4.5, 5.0, false)], 'SystemAudio');
    expect(vm.microphoneTranscript.at(-1)?.text).toBe('thing to discuss, but I made a decision');
    expect(vm.systemAudioTranscript.at(-1)?.text).toBe('whatever time');
  });
});

describe('decodeLiveTranscriptionResponse', () => {
  it('decodes live frames and rejects acknowledgments and malformed frames', () => {
    const frame = JSON.stringify({ lines: [{ text: 'hi', speaker: 2, line_complete: true, timeline_start_seconds: 1.5 }], remaining_time_transcription: 0, remaining_time_diarization: 0, state: 'listening' });
    const decoded = decodeLiveTranscriptionResponse(frame);
    expect(decoded?.state).toBe('listening');
    expect(decoded?.lines[0]).toMatchObject({ text: 'hi', speakerId: 'speaker1', lineComplete: true, timelineStartSeconds: 1.5 });
    expect(decodeLiveTranscriptionResponse('{"type":"audio_ack","bytes_received":10}')).toBeNull();
    expect(decodeLiveTranscriptionResponse('{"lines":[{"nope":1}],"remaining_time_transcription":0,"remaining_time_diarization":0}')).toBeNull();
    expect(decodeLiveTranscriptionResponse('not json')).toBeNull();
  });
});
