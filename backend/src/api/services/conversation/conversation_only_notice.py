"""Tells the answering model when a turn was sent with Conversation only turned on.

Delegation to a Paprika agent task is decided by Basil's router before the answering model sees a turn, never by the model itself. On a Conversation only turn the router is skipped, so the model has no way to know that agent tasks exist or that the user can turn the box off. This notice gives it that one fact so it can point the user to the checkbox instead of just saying it cannot do something.
"""

from __future__ import annotations

from typing import Sequence

from .conversation_models import Message, MessageRole

# The checkbox label in web-components/BasilBoard/src/capabilities/conversation/ConversationComposer.tsx. A test keeps the two in step.
CONVERSATION_ONLY_LABEL = "Conversation only"

CONVERSATION_ONLY_INSTRUCTION = (
    "Mode (from Basil, not written by the user): this message was sent with \"" + CONVERSATION_ONLY_LABEL + "\" turned on, so Basil's Paprika agent tasks are unavailable to you in this reply. "
    "Paprika works with the user's files and connected services, asks for approvals, runs long multi-step jobs, and researches the live web when you cannot search it yourself. "
    "Answer from what you know and what your own tools can do. "
    "If the request truly needs one of those agent capabilities, say so in a sentence and suggest unchecking \"" + CONVERSATION_ONLY_LABEL + "\" below the message box and sending the message again. "
    "Do not suggest this for anything you can answer yourself, and do not mention this note otherwise."
)


def newest_turn_is_conversation_only(messages: Sequence[Message]) -> bool:
    """Return True when the newest user message was sent with Conversation only turned on."""
    for message in reversed(messages):
        if message.role == MessageRole.USER:
            return message.metadata.get("delegation_opt_out") is True
    return False
