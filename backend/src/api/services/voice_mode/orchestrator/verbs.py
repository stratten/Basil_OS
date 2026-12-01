"""Spoken verbs that must work instantly and offline, so they never wait for the model."""

from __future__ import annotations

from typing import Literal, Optional

from ..session_support import STOP_PHRASES, normalize_command

PAUSE_PHRASES = frozenset({"pause listening", "stop listening", "go quiet", "go quiet for a while", "mute yourself", "be quiet for a while"})
END_PHRASES = frozenset({"end voice mode", "turn off voice mode", "stop voice mode", "end the session", "end session", "goodbye basil", "bye basil", "goodbye", "bye"})
NEVER_MIND_PHRASES = frozenset({"never mind", "nevermind", "forget it", "forget that", "scratch that", "cancel that"})

Verb = Literal["stop_speaking", "pause_listening", "end_session", "park_focus"]


def spoken_verb(text: str) -> Optional[Verb]:
    """The fixed verb for a verb phrase, or None when the utterance needs the orchestrator."""
    normalized = normalize_command(text)
    if not normalized:
        return None
    if normalized in STOP_PHRASES:
        return "stop_speaking"
    if normalized in PAUSE_PHRASES:
        return "pause_listening"
    if normalized in END_PHRASES:
        return "end_session"
    if normalized in NEVER_MIND_PHRASES:
        return "park_focus"
    return None
