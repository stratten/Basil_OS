"""The pure rules for approving by voice: what may be approved this way, what is read back, and what counts as a spoken yes or no. No model is involved anywhere in this path."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal, Optional

VOICE_APPROVABLE_TYPES = frozenset({"shell"})
VOICE_APPROVABLE_RISKS = frozenset({"low", "medium"})
MAX_READ_BACK_COMMAND_CHARS = 160
READ_BACK_REASON_CHARS = 140
READ_BACK_TTL_SECONDS = 90.0

APPROVED_NOTE = "Approved by voice. The speaker was verified against the voiceprint."
DENIED_NOTE = "Denied by voice."

UNVERIFIED_TEXT = "I couldn't confirm that was you, so please use the approval card on screen."
EXPLICIT_TEXT = "To allow it, say approve. To refuse, say deny."
ALREADY_DECIDED_TEXT = "That one was already decided."
CHANGED_TEXT = "That approval changed, so I did not act on it. Please check the card on screen."
APPROVED_TEXT = "Approved."
DENIED_TEXT = "Okay, denied."

Verdict = Literal["approve", "deny", "explicit"]

_PUNCTUATION = re.compile(r"[^\w\s']")
_FILLER = r"(?:(?:yes|yeah|yep|ok|okay|sure|please|basil)\s+)*"
_APPROVE = re.compile(rf"^{_FILLER}(?:go ahead and\s+)?(?:i\s+)?(?:approve|approved|allow)(?:\s+(?:it|that|this|the command|the request))?(?:\s+please)?$")
_DENY = re.compile(r"^(?:(?:ok|okay|please|basil)\s+)*(?:no|nope|deny|denied|reject|decline|block|don'?t allow|do not allow|don'?t approve|do not approve)(?:\s+(?:it|that|this|the command|the request))?(?:\s+please)?$")
_BARE_YES = re.compile(r"^(?:yes|yeah|yep|ok|okay|sure|go ahead|do it|go for it|fine|alright)(?:\s+please)?$")


def approval_verdict(text: str) -> Optional[Verdict]:
    """Read a whole utterance as approve, deny, or a bare yes that must be made explicit. Anything else is not an answer."""
    cleaned = " ".join(_PUNCTUATION.sub(" ", (text or "").lower().replace("\u2019", "'")).split())
    if not cleaned:
        return None
    if _DENY.match(cleaned):
        return "deny"
    if _APPROVE.match(cleaned):
        return "approve"
    if _BARE_YES.match(cleaned):
        return "explicit"
    return None


def voice_block_reason(record: dict) -> Optional[str]:
    """Why this approval may not be decided by voice, or None when it may. The stored record is the only source."""
    if record.get("status") != "pending":
        return "not_pending"
    if str(record.get("execution_type") or "") not in VOICE_APPROVABLE_TYPES:
        return "type_not_allowed"
    if str(record.get("risk_level") or "") not in VOICE_APPROVABLE_RISKS:
        return "risk_too_high"
    command = str(record.get("command") or "")
    if not command.strip() or "\n" in command.strip() or len(command.strip()) > MAX_READ_BACK_COMMAND_CHARS:
        return "too_long_to_read_back"
    return None


def read_back_text(record: dict) -> str:
    """The sentence Basil speaks before it listens for approve or deny. It is built from the stored record, never from a model."""
    command = " ".join(str(record.get("command") or "").split())
    reason = " ".join(str(record.get("reason") or "").split())[:READ_BACK_REASON_CHARS].rstrip(" .")
    why = f" {reason}." if reason else ""
    return f"An agent wants to run this command: {command}.{why} Say approve to allow it once, or deny to refuse. You can also use the approval card on screen."


@dataclass(frozen=True)
class PendingVoiceApproval:
    approval_id: str
    task_id: str
    revision: int
    expires_at: float
