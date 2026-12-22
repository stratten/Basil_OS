import { describe, expect, it } from 'vitest';
import { captureStateControlMessage, MeetingRecordingClock, reconnectDelaySeconds, streamClockMarkerMessage } from './meetingRecordingClock';
import { liveTranscriptionControlMessage } from './meetingStartup';

/** Vectors from Swift's `RecordingClockTests`. */
function makeClock(): { clock: MeetingRecordingClock; time: { value: number } } {
  const time = { value: 100 };
  return { clock: new MeetingRecordingClock(() => time.value), time };
}

describe('MeetingRecordingClock', () => {
  it('excludes paused spans', () => {
    const { clock, time } = makeClock();
    clock.start();
    time.value += 10;
    clock.pause();
    expect(clock.isRunning).toBe(false);
    time.value += 300;
    expect(clock.elapsedSeconds()).toBeCloseTo(10, 4);
    clock.resume();
    time.value += 5;
    expect(clock.elapsedSeconds()).toBeCloseTo(15, 4);
    expect(clock.isRunning).toBe(true);
  });

  it('freezes on stop, refuses to resume, and resets on start', () => {
    const { clock, time } = makeClock();
    clock.start();
    time.value += 42;
    clock.stop();
    time.value += 100;
    expect(clock.elapsedSeconds()).toBeCloseTo(42, 4);
    clock.resume();
    expect(clock.isRunning).toBe(false);
    clock.start();
    expect(clock.elapsedSeconds()).toBeCloseTo(0, 4);
  });

  it('treats repeated pause and resume as no-ops', () => {
    const { clock, time } = makeClock();
    clock.resume();
    expect(clock.isRunning).toBe(false);
    clock.start();
    time.value += 3;
    clock.pause();
    clock.pause();
    time.value += 3;
    clock.resume();
    clock.resume();
    time.value += 1;
    expect(clock.elapsedSeconds()).toBeCloseTo(4, 4);
  });

  it('spaces markers per source and lets them be reset', () => {
    const { clock } = makeClock();
    clock.start();
    expect(clock.claimMarker('Microphone', 0.1)).toBe(true);
    expect(clock.claimMarker('Microphone', 1.0)).toBe(false);
    expect(clock.claimMarker('SystemAudio', 1.0)).toBe(true);
    expect(clock.claimMarker('Microphone', 2.2)).toBe(true);
    clock.resetMarker('Microphone');
    expect(clock.claimMarker('Microphone', 2.3)).toBe(true);
    expect(clock.claimMarker('Microphone', Number.NaN)).toBe(false);
    clock.pause();
    expect(clock.claimMarker('SystemAudio', 10)).toBe(false);
  });
});

describe('capture control messages', () => {
  it('are valid JSON with the expected fields', () => {
    const marker = JSON.parse(streamClockMarkerMessage(12.34567));
    expect(marker.type).toBe('native_stream_clock');
    expect(marker.elapsed_seconds).toBeCloseTo(12.3457, 5);
    expect(JSON.parse(streamClockMarkerMessage(-5)).elapsed_seconds).toBe(0);
    expect(JSON.parse(captureStateControlMessage(true))).toEqual({ type: 'native_capture_state', paused: true });
    expect(JSON.parse(liveTranscriptionControlMessage(false))).toEqual({ type: 'native_live_transcription', enabled: false });
  });

  it('never contain the words the backend treats as a termination request', () => {
    const messages = [
      streamClockMarkerMessage(1),
      captureStateControlMessage(true),
      captureStateControlMessage(false),
      liveTranscriptionControlMessage(true),
      liveTranscriptionControlMessage(false),
    ];
    for (const message of messages) {
      for (const word of ['close', 'terminate', 'kill_process', 'force_terminate']) expect(message).not.toContain(word);
    }
  });
});

describe('reconnectDelaySeconds', () => {
  it('backs off 1, 2, 4, 8, then every 10 seconds', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 100].map(reconnectDelaySeconds)).toEqual([0, 1, 2, 4, 8, 10, 10, 10]);
  });
});
