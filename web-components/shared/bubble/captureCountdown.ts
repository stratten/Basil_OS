/** The backend ends a voice capture after this many seconds of silence once the person has spoken. Must match WAKE_WORD_SILENCE_SECONDS in backend/src/api/services/wake_word/capture_endpointing.py. Every ring that draws the countdown divides by this, so the standalone capture panel and the result window agree. */
export const END_OF_SPEECH_COUNTDOWN_SECONDS = 2.5;

/** The ring colors for that countdown, shared for the same reason. */
export const END_OF_SPEECH_RING_FROM = 'orange';
export const END_OF_SPEECH_RING_TO = 'red';

/** The fraction of the countdown that is left, from 1 down to 0, for a number of seconds remaining. Zero or less means no countdown is running. */
export function endOfSpeechRingProgress(secondsRemaining: number): number {
  if (!(secondsRemaining > 0)) return 0;
  return Math.min(1, secondsRemaining / END_OF_SPEECH_COUNTDOWN_SECONDS);
}
