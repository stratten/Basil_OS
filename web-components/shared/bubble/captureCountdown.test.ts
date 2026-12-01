import { describe, expect, it } from 'vitest';
import { END_OF_SPEECH_COUNTDOWN_SECONDS, endOfSpeechRingProgress } from './captureCountdown';

describe('endOfSpeechRingProgress', () => {
  it('is a full ring when the whole countdown is left and drains to empty', () => {
    expect(endOfSpeechRingProgress(END_OF_SPEECH_COUNTDOWN_SECONDS)).toBe(1);
    expect(endOfSpeechRingProgress(END_OF_SPEECH_COUNTDOWN_SECONDS / 2)).toBeCloseTo(0.5);
    expect(endOfSpeechRingProgress(0.01)).toBeGreaterThan(0);
  });

  it('means no countdown for zero, a negative value, or a value that is not a number', () => {
    expect(endOfSpeechRingProgress(0)).toBe(0);
    expect(endOfSpeechRingProgress(-1)).toBe(0);
    expect(endOfSpeechRingProgress(Number.NaN)).toBe(0);
  });

  it('never draws more than a full ring for a value above the countdown', () => {
    expect(endOfSpeechRingProgress(10)).toBe(1);
  });
});
