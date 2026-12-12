"""Why an approval request ended without the person saying no, handed to the tool that asked.

Tools that ask through ``ExecutionApprovalService.request_approval`` get only a yes or no back. A no can mean the person declined, but it can also mean a policy blocked the call before any card was shown, the card timed out, or no approval channel was open. Reporting all of those as "the user denied the request" sends the agent, and then the person, looking for a refusal that never happened. This records the real reason for the request that was just answered, and the tool reads it once when it builds its message.
"""

from __future__ import annotations

from contextvars import ContextVar
from typing import Optional

# One value per asyncio task, so two tasks asking at once never see each other's reason.
_latest_refusal_reason: ContextVar[str] = ContextVar("basil_latest_refusal_reason", default="")

# The outcome statuses in which the person did not decline: they were never asked, or never answered.
NOT_A_USER_DECISION_STATUSES = frozenset({"policy_blocked", "approval_unavailable", "approval_timed_out", "approval_error"})


def remember_refusal_reason(status: Optional[str], reason: Optional[str]) -> None:
    """Record why the request just answered was not approved, or clear the record when the person decided or approved it."""
    if status in NOT_A_USER_DECISION_STATUSES and (reason or "").strip():
        _latest_refusal_reason.set(reason.strip())
    else:
        _latest_refusal_reason.set("")


def take_refusal_reason() -> str:
    """The reason the request this task just made was refused without the person's decision, or an empty string. Reading it clears it, so it is used once."""
    reason = _latest_refusal_reason.get()
    if reason:
        _latest_refusal_reason.set("")
    return reason


def not_a_user_decision_message(reason: str) -> str:
    """The sentence for the agent when a call was refused and the person never declined it."""
    ending = "" if reason.endswith((".", "!", "?")) else "."
    return f"This call was not run, and the user did not deny it. {reason}{ending} Do not tell the user they denied it."
