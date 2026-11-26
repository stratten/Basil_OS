"""The words a person types when they decline an approval, handed to the agent that asked.

The approval card lets the person write guidance with a denial, such as the exact text they want sent instead. The shell tool reads it from the outcome of its request. Every other tool that asks for approval reports the denial in its own words, and several of them receive only a yes or no, so ``ExecutionApprovalService`` also records the guidance here for the task that asked. A tool that reports a denial calls ``take_denial_guidance`` for the sentence to add to what it tells the agent.
"""

from __future__ import annotations

from contextvars import ContextVar
from typing import Optional

DENIAL_GUIDANCE_PREFIX = "The user added this guidance with the denial:"

# One value per asyncio task, so two tasks asking at once never see each other's guidance.
_latest_guidance: ContextVar[str] = ContextVar("basil_latest_denial_guidance", default="")


def format_denial_guidance(note: Optional[str]) -> str:
    """The sentence that tells the agent what the person wrote, or an empty string when they wrote nothing. It always ends with a full stop, so text that follows it never runs on."""
    cleaned = (note or "").strip()
    if not cleaned:
        return ""
    ending = "" if cleaned.endswith((".", "!", "?")) else "."
    return f"{DENIAL_GUIDANCE_PREFIX} {cleaned}{ending}"


def remember_denial_guidance(note: Optional[str]) -> None:
    """Record the guidance for the request that was just answered, replacing whatever the previous request left."""
    _latest_guidance.set(format_denial_guidance(note))


def take_denial_guidance() -> str:
    """The guidance sentence for the request this task just made, or an empty string. Reading it clears it, so it is used once."""
    sentence = _latest_guidance.get()
    if sentence:
        _latest_guidance.set("")
    return sentence


def append_denial_guidance(message: str) -> str:
    """``message`` unchanged when the person wrote nothing, otherwise ``message`` ended with a full stop and followed by their guidance."""
    sentence = take_denial_guidance()
    if not sentence:
        return message
    return f"{message.rstrip().rstrip('.')}. {sentence}"
