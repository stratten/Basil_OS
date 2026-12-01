"""Feeds the client's audio to a private "Hey Basil" detector and reports detections."""

from __future__ import annotations

import logging
import time
from typing import Callable, Optional

import numpy as np

logger = logging.getLogger(__name__)

WAKE_FRAME_SAMPLES = 1280
WAKE_DEBOUNCE_SECONDS = 3.0
WAKE_SENSITIVITY = 0.75


def _default_detector_factory(callback: Callable[[str], None]):
    from api.services.wake_word.wake_word_detector import WakeWordDetector

    return WakeWordDetector(
        wake_phrases_models=["hey_basil"],
        sensitivity=WAKE_SENSITIVITY,
        on_wake_word_detected_callback=callback,
    )


class WakeListener:
    def __init__(self, detector_factory: Callable[[Callable[[str], None]], object] = _default_detector_factory, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._fired = False
        self._last_fire = float("-inf")
        self._pending = np.zeros(0, dtype=np.int16)
        self._detector = detector_factory(self._on_detected)

    @property
    def available(self) -> bool:
        return getattr(self._detector, "oww_model", None) is not None

    def _on_detected(self, _model_name: str) -> None:
        now = self._clock()
        if now - self._last_fire < WAKE_DEBOUNCE_SECONDS:
            return
        self._last_fire = now
        self._fired = True

    def feed(self, pcm16: np.ndarray) -> bool:
        """Return True when a wake word was detected anywhere in this audio."""
        if not self.available or pcm16.size == 0:
            return False
        self._pending = np.concatenate([self._pending, pcm16.astype(np.int16, copy=False)])
        while self._pending.size >= WAKE_FRAME_SAMPLES:
            frame = self._pending[:WAKE_FRAME_SAMPLES]
            self._pending = self._pending[WAKE_FRAME_SAMPLES:]
            try:
                self._detector.process_audio_frame(frame)
            except Exception:
                logger.warning("Wake word frame failed", exc_info=True)
                break
        fired, self._fired = self._fired, False
        return fired

    def reset(self) -> None:
        self._pending = np.zeros(0, dtype=np.int16)
        self._fired = False
        reset = getattr(self._detector, "reset_detection_state", None)
        if callable(reset):
            reset()
