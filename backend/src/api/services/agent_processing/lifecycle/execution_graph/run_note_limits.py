"""How long a note, or a message of checklist decisions, may be for the model a run is using.

A note becomes a permanent message in the run's context and compaction removes older tool results before it touches a user message, so what protects the run is a share of the model's prompt budget, not a fixed number of characters. The agent loop records its prompt budget here when a run starts, and the routes that accept notes and decisions read it back.
"""

from __future__ import annotations

import threading
from collections import OrderedDict
from dataclasses import dataclass
from typing import Iterable, Optional

from .context_window_budget import CHARS_PER_TOKEN_ESTIMATE

# The most of a run's prompt budget one note may take. The rest is left for the system prompt, the tools, the conversation so far, and the model's work.
NOTE_BUDGET_SHARE = 0.25
# The share past which the composer warns, as a share of the largest note allowed.
WARN_SHARE_OF_MAXIMUM = 0.4
# Used when no run has recorded a budget for the task, for example after the backend restarted. About the size of a small local model's window.
UNKNOWN_PROMPT_BUDGET_TOKENS = 30_000
# No model, however large its window, is sent a single note longer than this. It also bounds the size of a request body.
ABSOLUTE_MAX_NOTE_CHARS = 250_000
# Even the smallest window allows a short sentence or two.
MINIMUM_NOTE_CHARS = 500
MAX_REMEMBERED_TASKS = 256

_lock = threading.Lock()
_budgets: "OrderedDict[str, int]" = OrderedDict()


@dataclass(frozen=True)
class NoteLimits:
    """The longest note this run can take, and where a longer one starts to deserve a warning."""

    max_chars: int
    warn_chars: int
    # False when no run recorded a budget and a default was used.
    known: bool


def remember_prompt_budget(task_ids: Iterable[str], budget_tokens: Optional[int]) -> None:
    """Record the prompt budget a run started with under each of its task ids, or forget it when the budget is unknown."""
    ids = [str(task_id).strip() for task_id in task_ids if str(task_id or "").strip()]
    with _lock:
        for task_id in ids:
            if isinstance(budget_tokens, int) and not isinstance(budget_tokens, bool) and budget_tokens > 0:
                _budgets[task_id] = budget_tokens
                _budgets.move_to_end(task_id)
            else:
                _budgets.pop(task_id, None)
        while len(_budgets) > MAX_REMEMBERED_TASKS:
            _budgets.popitem(last=False)


def limits_for_budget(budget_tokens: Optional[int]) -> NoteLimits:
    known = isinstance(budget_tokens, int) and not isinstance(budget_tokens, bool) and budget_tokens > 0
    budget = int(budget_tokens) if known else UNKNOWN_PROMPT_BUDGET_TOKENS
    maximum = int(budget * NOTE_BUDGET_SHARE * CHARS_PER_TOKEN_ESTIMATE)
    maximum = max(MINIMUM_NOTE_CHARS, min(ABSOLUTE_MAX_NOTE_CHARS, maximum))
    return NoteLimits(max_chars=maximum, warn_chars=int(maximum * WARN_SHARE_OF_MAXIMUM), known=known)


def note_limits_for(*task_ids: str) -> NoteLimits:
    """The limits for a run known by any of these task ids, the turn's or its chain root's. The first id with a recorded budget decides."""
    with _lock:
        for task_id in task_ids:
            budget = _budgets.get(str(task_id or "").strip())
            if budget:
                return limits_for_budget(budget)
    return limits_for_budget(None)


def reset_note_budgets_for_tests() -> None:
    with _lock:
        _budgets.clear()


def too_long_message(length: int, limits: NoteLimits) -> str:
    return (
        f"This is about {length:,} characters, and the model for this run can take about {limits.max_chars:,} in one note. "
        "Shorten it, or attach the text as a file."
    )
