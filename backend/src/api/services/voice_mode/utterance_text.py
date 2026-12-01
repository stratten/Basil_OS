"""Text helpers for utterances: wake-phrase stripping and the guard that ignores Basil's own recent speech."""

from __future__ import annotations

import re
import time
from collections import deque
from typing import Callable

_WAKE_PREFIX = re.compile(r"^\s*(?:(?:hey|hay|hi|okay|ok)[\s,.!-]+)?ba[sz][ei]l\w*[\s,.!?:;-]*", re.IGNORECASE)
_WORD = re.compile(r"[a-z0-9']{2,}")

OWN_SPEECH_WINDOW_SECONDS = 45.0
OWN_SPEECH_MIN_WORDS = 4
OWN_SPEECH_OVERLAP = 0.7


def strip_wake_phrase(text: str) -> str:
    """Remove a leading "Hey Basil" (and common mis-hearings) from a transcript."""
    return _WAKE_PREFIX.sub("", text or "", count=1).strip()


def contains_wake_phrase(text: str) -> bool:
    return bool(_WAKE_PREFIX.match(text or ""))


class SpokenTextMemory:
    """Remembers what Basil said recently so the microphone hearing it back is not treated as the user."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._items: deque[tuple[float, set[str]]] = deque()

    def remember(self, text: str) -> None:
        words = set(_WORD.findall((text or "").lower()))
        if words:
            self._items.append((self._clock(), words))
        self._expire()

    def _expire(self) -> None:
        cutoff = self._clock() - OWN_SPEECH_WINDOW_SECONDS
        while self._items and self._items[0][0] < cutoff:
            self._items.popleft()

    def matches(self, heard: str) -> bool:
        """True when at least 70 percent of the heard words (four or more) appear in recent spoken text."""
        self._expire()
        heard_words = _WORD.findall((heard or "").lower())
        if len(heard_words) < OWN_SPEECH_MIN_WORDS:
            return False
        spoken: set[str] = set()
        for _stamp, words in self._items:
            spoken |= words
        if not spoken:
            return False
        overlap = sum(1 for word in heard_words if word in spoken) / len(heard_words)
        return overlap >= OWN_SPEECH_OVERLAP
