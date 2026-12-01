"""Cuts a continuous 16 kHz stream into speech segments with a short pre-roll, using Silero voice activity detection."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Optional

import numpy as np

from api.services.wake_word.capture_endpointing import (
    FRAME_SAMPLES,
    FRAME_SECONDS,
    SAMPLE_RATE,
    SpeechProbability,
    create_speech_probability,
)


@dataclass(frozen=True)
class SpeechSegment:
    audio: np.ndarray
    start_seconds: float
    end_seconds: float
    speech_seconds: float

    @property
    def duration_seconds(self) -> float:
        return self.end_seconds - self.start_seconds


class SpeechSegmenter:
    """Feed Int16 PCM; receive finished segments. Audio outside segments is discarded immediately."""

    def __init__(
        self,
        probability: Optional[SpeechProbability] = None,
        *,
        end_silence_seconds: float = 0.8,
        min_speech_seconds: float = 0.25,
        pre_roll_seconds: float = 0.4,
        max_segment_seconds: float = 30.0,
        start_probability: float = 0.5,
        end_probability: float = 0.35,
    ) -> None:
        self._probability = probability or create_speech_probability()
        self._end_silence_frames = max(1, round(end_silence_seconds / FRAME_SECONDS))
        self._min_speech_frames = max(1, round(min_speech_seconds / FRAME_SECONDS))
        self._max_frames = max(1, round(max_segment_seconds / FRAME_SECONDS))
        self._start_probability = start_probability
        self._end_probability = end_probability
        self._pre_roll: deque[np.ndarray] = deque(maxlen=max(1, round(pre_roll_seconds / FRAME_SECONDS)))
        self._pending = np.zeros(0, dtype=np.float32)
        self._frames_seen = 0
        self._active: Optional[list[np.ndarray]] = None
        self._active_start_frame = 0
        self._speech_frames = 0
        self._silence_frames = 0

    @property
    def audio_clock_seconds(self) -> float:
        return self._frames_seen * FRAME_SECONDS

    @property
    def in_speech(self) -> bool:
        return self._active is not None

    @property
    def active_speech_seconds(self) -> float:
        """Seconds of detected speech in the segment that is still open, or zero."""
        return self._speech_frames * FRAME_SECONDS if self._active is not None else 0.0

    def reset(self) -> None:
        self._probability.reset()
        self._pre_roll.clear()
        self._pending = np.zeros(0, dtype=np.float32)
        self._active = None
        self._speech_frames = 0
        self._silence_frames = 0

    def feed(self, pcm16: np.ndarray) -> list[SpeechSegment]:
        if pcm16.size == 0:
            return []
        samples = pcm16.astype(np.float32) / 32768.0
        self._pending = np.concatenate([self._pending, samples])
        finished: list[SpeechSegment] = []
        while self._pending.size >= FRAME_SAMPLES:
            frame = self._pending[:FRAME_SAMPLES]
            self._pending = self._pending[FRAME_SAMPLES:]
            segment = self._advance(frame, float(self._probability(frame)))
            if segment is not None:
                finished.append(segment)
        return finished

    def _advance(self, frame: np.ndarray, probability: float) -> Optional[SpeechSegment]:
        self._frames_seen += 1
        if self._active is None:
            if probability >= self._start_probability:
                self._active = list(self._pre_roll) + [frame]
                self._active_start_frame = self._frames_seen - len(self._active)
                self._speech_frames = 1
                self._silence_frames = 0
                self._pre_roll.clear()
            else:
                self._pre_roll.append(frame)
            return None
        self._active.append(frame)
        if probability >= self._end_probability:
            self._speech_frames += 1
            self._silence_frames = 0
        else:
            self._silence_frames += 1
        if self._silence_frames >= self._end_silence_frames or len(self._active) >= self._max_frames:
            return self._finish()
        return None

    def _finish(self) -> Optional[SpeechSegment]:
        frames = self._active or []
        speech_frames = self._speech_frames
        start_frame = self._active_start_frame
        self._active = None
        self._speech_frames = 0
        self._silence_frames = 0
        self._probability.reset()
        if speech_frames < self._min_speech_frames:
            return None
        audio = np.concatenate(frames) if frames else np.zeros(0, dtype=np.float32)
        return SpeechSegment(
            audio=audio,
            start_seconds=start_frame * FRAME_SECONDS,
            end_seconds=(start_frame + len(frames)) * FRAME_SECONDS,
            speech_seconds=speech_frames * FRAME_SECONDS,
        )


__all__ = ["SpeechSegmenter", "SpeechSegment", "SAMPLE_RATE"]
