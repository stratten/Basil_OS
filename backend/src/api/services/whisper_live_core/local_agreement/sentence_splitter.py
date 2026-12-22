"""Cross-platform pure-Python sentence splitter for live transcription buffer trimming.

Replaces ``mosestokenizer.MosesSentenceSplitter``, which spawned a Perl subprocess wrapped in GNU ``stdbuf`` (Homebrew ``coreutils``) and failed on Windows and fresh macOS/Linux setups.
"""

from __future__ import annotations

import re
from typing import Iterable, List, Union

_ABBREVIATIONS = frozenset({
    "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e",
    "fig", "al", "inc", "ltd", "corp", "no", "vol", "jan", "feb", "mar", "apr",
    "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "u.s", "u.k",
})

_SENTENCE_BREAK_RE = re.compile(
    r"(?<=[.!?。！？])\s+(?=(?:[\"'(\[\u201c\u2018]*[A-Z0-9\u00C0-\u024F\u0400-\u04FF\u4E00-\u9FFF]))"
)
_CJK_BREAK_RE = re.compile(r"(?<=[。！？])")


class CrossPlatformSentenceSplitter:
    """Deterministic, zero-subprocess sentence splitter compatible with OnlineASRProcessor."""

    def __init__(self, language: str = "en") -> None:
        self.language = (language or "en").lower()

    def split(self, text: Union[str, Iterable[str]]) -> List[str]:
        if not isinstance(text, str):
            text = " ".join(str(part) for part in text if part)
        cleaned = text.strip()
        if not cleaned:
            return []
        if self.language in {"zh", "yue", "ja"}:
            return [seg.strip() for seg in _CJK_BREAK_RE.split(cleaned) if seg.strip()]

        raw_parts = _SENTENCE_BREAK_RE.split(cleaned)
        merged: List[str] = []
        for part in raw_parts:
            segment = part.strip()
            if not segment:
                continue
            if merged and self._ends_with_abbreviation(merged[-1]):
                merged[-1] = f"{merged[-1]} {segment}"
            else:
                merged.append(segment)
        return merged

    def __call__(self, text: Union[str, Iterable[str]]) -> List[str]:
        return self.split(text)

    @staticmethod
    def _ends_with_abbreviation(segment: str) -> bool:
        if not segment.endswith("."):
            return False
        token = segment.rsplit(None, 1)[-1].rstrip(".").lower()
        return token in _ABBREVIATIONS or (len(token) == 1 and token.isalpha())
