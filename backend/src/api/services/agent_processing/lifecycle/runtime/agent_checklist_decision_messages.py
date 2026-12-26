"""The self-contained message that carries a user's checklist decisions back to the agent.

The agent may be in a different turn, or a finished run, by the time the user submits, so each message names the item, repeats the proposal's question, and includes the exact answer and the proposal's details.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from .agent_checklist_prompt import short_id

# The most one decided item may add to a message, however much room the model has. The user's own answer is never cut (at its longest it is well under this), so a long proposal draft is what gives way.
MAX_BLOCK_CHARS = 8000
_SEPARATOR_CHARS = 2
_SHORTENED = "\n[The rest of this proposal is not repeated here.]"

_INTRO = (
    "These are my decisions on the proposals you attached to checklist items. "
    "Read ALL decisions together before acting: a later decision or note may add a precondition or stop-gate that supersedes earlier items. "
    "Verify any requested precondition cleanly (never from a suppressed or failed query) and stop if unmet or asked to confirm first. "
    "Check that each record still matches the proposal before acting; if it changed, replace the proposal instead. "
    "Update each item when its outcome happens."
)
# The authority block skips the user turn that only delivers submitted decisions, because the decisions themselves are listed separately.
DECISIONS_MESSAGE_INTRO = _INTRO


def answer_lines(answer: Dict[str, Any]) -> List[str]:
    """The answer as the lines of a message. The chosen options go on one line and the user's own words follow on their own, so a reader, and the transcript that lays the message out again, can tell them apart."""
    selected = "; ".join(str(value) for value in answer.get("selected") or [])
    text = str(answer.get("text") or "").strip()
    lines: List[str] = []
    if selected:
        lines.append(f"My answer: {selected}")
    if text:
        lines.append(f"In my own words: {text}")
    return lines or ["My answer: (no answer)"]


def decision_block(item: Dict[str, Any], limit: int = MAX_BLOCK_CHARS) -> str:
    """The text for one decided item. The item must carry both a proposal and a decision. The proposal's details are shortened, or left out, so that the block stays within `limit` characters. The question and the answer are never cut.

    The labels "Item", "Your question", "My answer", "In my own words" and "What you proposed" are read back by the transcript to lay the decisions out as cards (decisionsMessage.ts in the web component), and `_INTRO` begins the message. Change them together.
    """
    proposal = item["proposal"]
    decision = item["decision"]
    lines = [
        f"Item {short_id(item['id'])}: {item['title']}",
        f"Your question: {proposal['prompt']}",
        *answer_lines(decision.get("answer") or {}),
    ]
    details = str(proposal.get("details_markdown") or "").strip()
    if details:
        label = "What you proposed:\n"
        room = min(limit, MAX_BLOCK_CHARS) - len("\n".join(lines)) - len(label) - 1
        if len(details) > room:
            details = details[: max(room - len(_SHORTENED), 0)].rstrip() + _SHORTENED if room > len(_SHORTENED) else ""
        if details:
            lines.append(f"{label}{details}")
    return "\n".join(lines)


@dataclass(frozen=True)
class DecisionFit:
    """The decisions that fit in one message for the run's model, and the ones that did not."""

    # {"text": str, "item_ids": [full item ids]}, or None when nothing fit.
    message: Optional[Dict[str, Any]] = None
    # Left for a later submit because this message is full. Their answers stay staged.
    deferred_ids: List[str] = field(default_factory=list)
    # Too large for the model's context on their own, even without the proposal's details.
    too_large_ids: List[str] = field(default_factory=list)

    @property
    def fitted_ids(self) -> List[str]:
        return list(self.message["item_ids"]) if self.message else []


def fit_decision_message(items: List[Dict[str, Any]], max_chars: int) -> DecisionFit:
    """Put as many of the decided items as fit into one message of at most `max_chars` characters, in the order given.

    The answers come first: they are chosen without any proposal details, and a decision is held back only when its answer will not fit. Whatever room is left is then shared between the proposals' details, which are shortened or left out, because Basil already has its own proposals and the answer is what it needs. A later, smaller decision may fit where an earlier one did not.
    """
    room = max_chars - len(_INTRO) - _SEPARATOR_CHARS
    chosen: List[Dict[str, Any]] = []
    bare: List[str] = []
    deferred: List[str] = []
    too_large: List[str] = []
    for item in items:
        answer_only = decision_block(item, limit=0)
        cost = len(answer_only) + _SEPARATOR_CHARS
        if cost <= room:
            chosen.append(item)
            bare.append(answer_only)
            room -= cost
        elif cost > max_chars - len(_INTRO) - _SEPARATOR_CHARS:
            too_large.append(item["id"])
        else:
            deferred.append(item["id"])
    blocks: List[str] = []
    for position, (item, answer_only) in enumerate(zip(chosen, bare)):
        share = room // (len(chosen) - position)
        block = decision_block(item, limit=len(answer_only) + share)
        room -= len(block) - len(answer_only)
        blocks.append(block)
    message = {"text": "\n\n".join([_INTRO, *blocks]), "item_ids": [item["id"] for item in chosen]} if blocks else None
    return DecisionFit(message=message, deferred_ids=deferred, too_large_ids=too_large)
