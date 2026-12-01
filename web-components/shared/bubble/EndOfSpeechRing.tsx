import CaptureProgressRing from './CaptureProgressRing';
import {
  END_OF_SPEECH_COUNTDOWN_SECONDS,
  END_OF_SPEECH_RING_FROM,
  END_OF_SPEECH_RING_TO,
  endOfSpeechRingProgress,
} from './captureCountdown';

interface Props {
  size: number;
  /** Seconds left in the backend's end-of-speech countdown. The ring is full at the whole countdown, drains to empty at zero, and never draws more than full. */
  secondsRemaining: number;
  strokeWidth?: number;
}

/** The ring that drains while a voice capture counts down to its end. Every surface that shows the countdown renders this, so the rate, colors, and clamping stay the same everywhere. The caller decides when the countdown is running and positions the ring. */
export default function EndOfSpeechRing({ size, secondsRemaining, strokeWidth = 3 }: Props) {
  return (
    <CaptureProgressRing
      size={size}
      progress={endOfSpeechRingProgress(secondsRemaining)}
      ratePerSecond={-1 / END_OF_SPEECH_COUNTDOWN_SECONDS}
      color={END_OF_SPEECH_RING_FROM}
      strokeWidth={strokeWidth}
      gradientFrom={END_OF_SPEECH_RING_FROM}
      gradientTo={END_OF_SPEECH_RING_TO}
    />
  );
}
