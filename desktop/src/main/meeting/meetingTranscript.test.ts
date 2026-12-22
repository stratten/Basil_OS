import { describe, expect, it } from 'vitest';
import { postProcessingProgressLabel } from './meetingPublisher';
import { endsAtSentenceBoundary, joinTranscriptFragments, normalizeWhitespace } from './meetingTranscript';

/** Vectors from Swift's `TranscriptSentenceBreakTests`. */
describe('endsAtSentenceBoundary', () => {
  const minWords = 5;
  it('breaks on terminators, through closing quotes and trailing spaces', () => {
    expect(endsAtSentenceBoundary('We should check the outbound email log.', minWords)).toBe(true);
    expect(endsAtSentenceBoundary('Do you know how to do that?', minWords)).toBe(true);
    expect(endsAtSentenceBoundary('That was a lot of fun!', minWords)).toBe(true);
    expect(endsAtSentenceBoundary('and then he said "I do not know."', minWords)).toBe(true);
    expect(endsAtSentenceBoundary('Either way that is fine.   ', minWords)).toBe(true);
    expect(endsAtSentenceBoundary('We are putting it on AWS.', minWords)).toBe(true);
  });

  it('applies the minimum word gate', () => {
    expect(endsAtSentenceBoundary('Okay.', minWords)).toBe(false);
    expect(endsAtSentenceBoundary('Yeah.', minWords)).toBe(false);
    expect(endsAtSentenceBoundary('Thank you, thank you.', minWords)).toBe(false);
    expect(endsAtSentenceBoundary('one two three four five.', minWords)).toBe(true);
    expect(endsAtSentenceBoundary('one two three four.', minWords)).toBe(false);
    expect(endsAtSentenceBoundary('Okay.', 1)).toBe(true);
  });

  it('does not break mid-sentence, on commas, decimals, initials, or abbreviations', () => {
    expect(endsAtSentenceBoundary('So then do a start time of whenever you know before', minWords)).toBe(false);
    expect(endsAtSentenceBoundary('In this case we only want the outbound,', minWords)).toBe(false);
    expect(endsAtSentenceBoundary('We need to upgrade to version 3.', minWords)).toBe(false);
    expect(endsAtSentenceBoundary('I sent the message to B.', minWords)).toBe(false);
    expect(endsAtSentenceBoundary('They are based in the U.S.', minWords)).toBe(false);
    expect(endsAtSentenceBoundary('', minWords)).toBe(false);
    expect(endsAtSentenceBoundary('    ', minWords)).toBe(false);
  });
});

describe('transcript text joining', () => {
  it('joins fragments with one space unless punctuation attaches', () => {
    expect(joinTranscriptFragments('Hello', 'world')).toBe('Hello world');
    expect(joinTranscriptFragments('Hello', ', world')).toBe('Hello, world');
    expect(joinTranscriptFragments('Hello ', 'world')).toBe('Hello world');
    expect(joinTranscriptFragments('', 'world')).toBe('world');
  });

  it('normalizes spacing around punctuation', () => {
    expect(normalizeWhitespace('  so  , then.next ( one ) ')).toBe('so, then. next (one)');
  });
});

/** Vectors from Swift's `PostProcessingProgressMathTests` for the label. */
describe('postProcessingProgressLabel', () => {
  it('replaces re-transcription detail with a source count, or drops it for one source', () => {
    expect(postProcessingProgressLabel('Re-transcribing: 870s / 26:12', 1, 2)).toBe('Re-transcribing — source 1 of 2');
    expect(postProcessingProgressLabel('Re-transcribing: 12s / 00:30', 1, 1)).toBe('Re-transcribing');
    expect(postProcessingProgressLabel('Re-transcribing with Parakeet: chunk 2', 2, 2)).toBe('Re-transcribing — source 2 of 2');
  });

  it('passes other messages through', () => {
    expect(postProcessingProgressLabel('Loading Whisper model for re-transcription...', 1, 2)).toBe('Loading Whisper model for re-transcription...');
    expect(postProcessingProgressLabel('Identifying speakers...', 1, 2)).toBe('Identifying speakers...');
  });
});
