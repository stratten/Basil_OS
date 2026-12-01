"""Pure helpers for the voice session: command vocabularies, text composition, and shadow records."""

from __future__ import annotations

import asyncio
import logging
import re
from datetime import datetime, timezone
from typing import Any, Awaitable, Optional, TypeVar

logger = logging.getLogger(__name__)

T = TypeVar("T")


class ListeningCheckUnavailable(Exception):
    """The check on whether ambient speech is meant for Basil could not be made. `reason` is the shadow-log reason, and it is shown in the pane, because speech dropped without a word of explanation looks exactly like Basil not hearing."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


async def bounded(awaitable: Awaitable[T], seconds: float, label: str) -> tuple[bool, Optional[T]]:
    """Wait up to `seconds` for `awaitable`; return (True, value) or (False, None) after abandoning it.

    `asyncio.wait_for` waits for a canceled call to finish cleaning up, so a hung network stream can stall it far past the limit. This helper cancels the call and moves on without waiting. An exception raised by the call itself still propagates.
    """
    task = asyncio.ensure_future(awaitable)
    try:
        done, _pending = await asyncio.wait({task}, timeout=seconds)
    except asyncio.CancelledError:
        task.cancel()
        raise
    if task in done:
        return True, task.result()
    task.cancel()
    task.add_done_callback(lambda finished: finished.cancelled() or finished.exception())
    logger.warning("Voice Mode gave up waiting for %s after %.0f seconds", label, seconds)
    return False, None


STOP_PHRASES = frozenset(
    {
        "stop",
        "stop talking",
        "stop it",
        "okay stop",
        "that's enough",
        "enough",
        "be quiet",
        "quiet",
        "pause",
        "hold on",
        "wait",
        "shut up",
    }
)

YES_PHRASES = frozenset(
    {"yes", "yeah", "yep", "yup", "sure", "do it", "go ahead", "confirm", "yes please", "please do", "correct", "that's right", "yes cancel it"}
)
NO_PHRASES = frozenset(
    {"no", "nope", "don't", "do not", "never mind", "nevermind", "leave it", "not now", "no thanks", "no thank you", "keep it", "don't cancel it"}
)

_COMMAND_FILLER = re.compile(r"^(?:(?:hey|hi|ok|okay)\s+)?(?:basil\s+)?|\s+please$", re.IGNORECASE)
_NON_WORD = re.compile(r"[^a-z0-9' ]+")
_APPROVAL_WORDS = re.compile(r"\b(approve|approved|approval|allow it|allow that|deny|deny it|reject it|decline)\b", re.IGNORECASE)

SHADOW_TEXT_LIMIT = 400

APPROVAL_REFUSAL_TEXT = "I can't approve that by voice. Please use the approval card on screen."
GENERIC_ERROR_TEXT = "Sorry, something went wrong with that request. You can see the details on screen."
PARKED_TEXT = "Okay, setting that aside."
NOTHING_PARKED_TEXT = "Okay."
PAUSED_TEXT = "Okay, I'll stay quiet for ten minutes. Say Hey Basil if you need me."
ENDING_TEXT = "Okay, turning voice mode off."


def normalize_command(text: str) -> str:
    cleaned = _NON_WORD.sub("", (text or "").lower().replace("\u2019", "'")).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    return _COMMAND_FILLER.sub("", cleaned).strip()


def is_stop_command(text: str) -> bool:
    return normalize_command(text) in STOP_PHRASES


def confirmation_answer(text: str) -> Optional[bool]:
    """True for an explicit yes, False for an explicit no, None for anything else."""
    normalized = normalize_command(text)
    if normalized in YES_PHRASES:
        return True
    if normalized in NO_PHRASES:
        return False
    return None


def is_approval_attempt(text: str) -> bool:
    return bool(_APPROVAL_WORDS.search(text or ""))


def shadow_record(
    *,
    score: Optional[float],
    speaker_decision: str,
    text: Optional[str],
    addressed: bool,
    action: str,
    mode: str,
    now: Optional[datetime] = None,
) -> dict[str, Any]:
    stamp = (now or datetime.now(timezone.utc)).isoformat()
    return {
        "ts": stamp,
        "speaker_score": None if score is None else round(float(score), 4),
        "speaker_decision": speaker_decision,
        "text": None if text is None else text[:SHADOW_TEXT_LIMIT],
        "addressed": addressed,
        "action": action,
        "mode": mode,
    }
