"""English text to Kokoro phoneme strings through misaki, without espeak-ng."""

from __future__ import annotations

import logging
import re
from typing import Optional

logger = logging.getLogger(__name__)

MAX_PHONEMES = 510
_WHITESPACE = re.compile(r"\s+")


class KokoroPhonemizer:
    """Wraps `misaki.en.G2P`. `fallback=None` keeps the GPL-3 espeak-ng path out; unknown words are dropped."""

    def __init__(self) -> None:
        self._engines: dict[bool, object] = {}

    def _engine(self, british: bool):
        engine = self._engines.get(british)
        if engine is None:
            from misaki import en

            engine = en.G2P(trf=False, british=british, fallback=None, unk="")
            self._engines[british] = engine
        return engine

    def phonemize(self, text: str, british: bool) -> list[str]:
        """Return one or more phoneme strings, each at most 510 characters, covering the whole text in order."""
        cleaned = _WHITESPACE.sub(" ", text or "").strip()
        if not cleaned:
            return []
        return [phonemes for phonemes in self._fit(cleaned, british, 0) if phonemes.strip()]

    def _fit(self, text: str, british: bool, depth: int) -> list[str]:
        phonemes, _tokens = self._engine(british)(text)
        phonemes = _WHITESPACE.sub(" ", phonemes or "").strip()
        if len(phonemes) <= MAX_PHONEMES or depth >= 8 or len(text) < 2:
            return [phonemes[:MAX_PHONEMES]]
        middle = len(text) // 2
        cut = self._best_cut(text, middle)
        left, right = text[:cut].strip(), text[cut:].strip()
        if not left or not right:
            return [phonemes[:MAX_PHONEMES]]
        return self._fit(left, british, depth + 1) + self._fit(right, british, depth + 1)

    @staticmethod
    def _best_cut(text: str, middle: int) -> int:
        candidates = [index + 1 for index, character in enumerate(text) if character in ",;:.!?"]
        if not candidates:
            candidates = [index + 1 for index, character in enumerate(text) if character == " "]
        if not candidates:
            return middle
        return min(candidates, key=lambda index: abs(index - middle))


_phonemizer: Optional[KokoroPhonemizer] = None


def get_phonemizer() -> KokoroPhonemizer:
    global _phonemizer
    if _phonemizer is None:
        _phonemizer = KokoroPhonemizer()
    return _phonemizer
