"""How an answer in the Companion chat can propose a follow-up (a To-Do or an Agent Task) for the user to approve.

The model decides, in the same reply, whether the user asked for something to be created or started. It signals that with a final line made of a protocol marker and one JSON object. Code never guesses intent from the user's wording: it removes the line from everything the user sees, validates the JSON, and shapes the result into the same review card every other proposal uses.
"""

from __future__ import annotations

import json
import logging
from typing import Optional, Sequence

from pydantic import ValidationError

from .investigator.models import ProposedAction

logger = logging.getLogger(__name__)

# The marker that starts the one-line proposal at the end of a chat answer.
PROPOSE_MARKER = "<<PROPOSE_ACTION>>"

PROPOSAL_ACTION_NAMES = {"todo": "a To-Do", "agent_task": "an Agent Task"}


def proposal_rule(actions: Sequence[str]) -> str:
    """Rule 5 when the user's settings let the Companion propose something, replacing the plain read-only rule."""
    offered = [action for action in actions if action in PROPOSAL_ACTION_NAMES]
    if not offered:
        return ""
    names = " or ".join(PROPOSAL_ACTION_NAMES[action] for action in offered)
    values = " or ".join(f'"{action}"' for action in offered)
    return (
        "5. You cannot edit files, run commands or send messages yourself, but you can PROPOSE a follow-up for the user to approve with one click: "
        f"{names}. Propose one only when the user asks you to create, start, submit or hand off something, or clearly wants a task made. "
        "Answer in plain words first and say what you are proposing. "
        f'Then end the reply with one final line made of exactly {PROPOSE_MARKER} followed by a single-line JSON object {{"action": {values}, "title": "a short title", "instruction": "a complete, self-contained instruction that needs no other context"}}. '
        "Base the title and instruction on what the user said and on the meeting, and never invent details. "
        f"Never write that line when the user did not ask for something to be made, never mention it, and never say the follow-up was already created or started, because it is only proposed."
    )


class TrailerFilter:
    """Removes the proposal line from a stream of text pieces and keeps what followed the marker.

    A piece that ends partway through the marker is held back until the next piece shows whether it completes it, so the marker is never shown even for an instant. Everything after the marker is captured, not shown.
    """

    def __init__(self, marker: str = PROPOSE_MARKER) -> None:
        self._marker = marker
        self._held = ""
        self._captured = ""
        self.seen = False

    @property
    def captured(self) -> str:
        return self._captured

    def feed(self, piece: str) -> str:
        if self.seen:
            self._captured += piece
            return ""
        buffered = self._held + piece
        position = buffered.find(self._marker)
        if position >= 0:
            self.seen = True
            self._held = ""
            self._captured = buffered[position + len(self._marker) :]
            return buffered[:position]
        keep = 0
        for length in range(min(len(self._marker) - 1, len(buffered)), 0, -1):
            if self._marker.startswith(buffered[-length:]):
                keep = length
                break
        self._held = buffered[len(buffered) - keep :] if keep else ""
        return buffered[: len(buffered) - keep] if keep else buffered

    def flush(self) -> str:
        """What is still held when the stream ends. A partial marker is an unfinished marker, not text, once it is long enough to be one."""
        held, self._held = self._held, ""
        return held if len(held) < 3 else ""


def parse_proposal_trailer(captured: str, allowed: Sequence[str]) -> Optional[ProposedAction]:
    """The follow-up the model proposed, or ``None`` when the line is not valid JSON, is malformed, or asks for an action the user's settings do not allow."""
    text = captured.strip()
    if not text:
        return None
    try:
        payload, _end = json.JSONDecoder().raw_decode(text)
    except ValueError:
        logger.info("Companion chat proposal line was not JSON; ignoring it")
        return None
    if not isinstance(payload, dict):
        return None
    try:
        proposed = ProposedAction.model_validate(payload)
    except ValidationError:
        logger.info("Companion chat proposal line did not match the contract; ignoring it")
        return None
    return proposed if proposed.action in allowed else None
