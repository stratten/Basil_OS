"""Collects speech segments for speaker enrollment and builds the profile when enough has been heard."""

from __future__ import annotations

from typing import Optional

import numpy as np

ENROLLMENT_PROMPTS: tuple[str, ...] = (
    "The quick brown fox jumps over the lazy dog near the quiet river.",
    "Basil, please remind me what we were working on this morning.",
    "I would like a short summary of today's most important tasks.",
    "Never mind that for a moment, what is the weather going to be like?",
    "Let's go back to the report and review the next steps.",
    "Read me the latest update, and tell me what you recommend.",
)


class EnrollmentCollector:
    def __init__(self, *, target_seconds: float = 20.0, min_segments: int = 4, min_segment_seconds: float = 1.5) -> None:
        self.target_seconds = target_seconds
        self.min_segments = min_segments
        self.min_segment_seconds = min_segment_seconds
        self._embeddings: list[np.ndarray] = []
        self._seconds = 0.0

    @property
    def seconds(self) -> float:
        return self._seconds

    @property
    def segments(self) -> int:
        return len(self._embeddings)

    @property
    def prompt(self) -> str:
        return ENROLLMENT_PROMPTS[len(self._embeddings) % len(ENROLLMENT_PROMPTS)]

    @property
    def complete(self) -> bool:
        return self._seconds >= self.target_seconds and len(self._embeddings) >= self.min_segments

    def add(self, embedding: Optional[np.ndarray], speech_seconds: float) -> bool:
        """Accept a segment when it was long enough to embed. Returns True when it was used."""
        if embedding is None or speech_seconds < self.min_segment_seconds:
            return False
        self._embeddings.append(embedding)
        self._seconds += speech_seconds
        return True

    def embeddings(self) -> list[np.ndarray]:
        return list(self._embeddings)
