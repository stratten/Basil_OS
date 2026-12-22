"""Send several plain replies to the same task as one message.

A reply that is not a structured decision (a note, or words about a checklist item that has no question) used to go out one request at a time, so on a finished task every reply started its own follow-up run. Here the replies are grouped by task and each group goes out once, in the same way staged decisions do.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, List, NamedTuple, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_decisions import (
    CLOSED_ITEM_STATUSES,
    proposal_state,
)
from api.services.agent_processing.lifecycle.execution_graph.run_note_limits import note_limits_for
from api.services.entity_graph.entity_reply import (
    MAX_REPLY_CHARS,
    EntityReplyError,
    ReplyTarget,
    _checklist_item,
    _latest_turn,
    deliver_to_task,
    resolve_reply_target,
)

logger = logging.getLogger(__name__)

_SEPARATOR = "\n\n"
_INTRO = (
    "These are my replies about several items of this task. "
    "Read ALL of them together before acting: a later reply may add a precondition or change an earlier one. "
    "Each reply names the item it is about."
)


class PlainReply(NamedTuple):
    """One reply the user wrote for an entity, with the words as they wrote them."""

    entity_id: str
    text: str


def reply_block(target: ReplyTarget, text: str) -> str:
    """The words for one reply, framed the way a single reply to that kind of entity is."""
    if target.kind == "checklist_item":
        return f'About your checklist item "{target.display_name}": {text}'
    return f'About the task "{target.display_name}": {text}' if target.display_name else text


def single_reply_text(target: ReplyTarget, text: str) -> str:
    """What goes out when a task has exactly one reply: the same words `send_reply` would send."""
    if target.kind == "checklist_item":
        return f'About your checklist item "{target.display_name}": {text}'
    return text


async def _refusal_for_plain_reply(knowledge_service: Any, target: ReplyTarget) -> Optional[str]:
    """Why this entity cannot take a plain reply here, or None. An item with an open question belongs to the decision flow."""
    if target.kind != "checklist_item":
        return None
    item = await _checklist_item(knowledge_service, target)
    if item is None:
        return "That checklist item no longer exists."
    state = proposal_state(item)
    # A decision that is with the agent, or that it has already acted on, does not stop the user from writing about the item.
    if state and state != "submitted" and item.get("status") not in CLOSED_ITEM_STATUSES:
        return "This item has a question to answer. Answer it as a decision instead."
    return None


def _fit(blocks: List[tuple], max_chars: int) -> tuple:
    """Pick the replies, in order, that fit one message of at most `max_chars`. Returns (chosen, deferred, too_large) as lists of entity ids with the chosen blocks."""
    room = max_chars - len(_INTRO) - len(_SEPARATOR)
    chosen: List[tuple] = []
    deferred: List[str] = []
    too_large: List[str] = []
    for entity_id, block in blocks:
        cost = len(block) + len(_SEPARATOR)
        if cost <= room:
            chosen.append((entity_id, block))
            room -= cost
        elif cost > max_chars - len(_INTRO) - len(_SEPARATOR):
            too_large.append(entity_id)
        else:
            deferred.append(entity_id)
    return chosen, deferred, too_large


async def _send_group(
    knowledge_service: Any,
    submission_service: Any,
    root_task_id: str,
    replies: List[tuple],
) -> Dict[str, Any]:
    """Send one task's replies together. `replies` holds (entity_id, target, text) in the order given. What does not fit is left for the user to send again."""
    turn = await _latest_turn(knowledge_service, root_task_id)
    limits = note_limits_for(str(turn.id), root_task_id)
    max_chars = min(limits.max_chars, MAX_REPLY_CHARS * 2)
    skipped: List[Dict[str, str]] = []
    if len(replies) == 1:
        entity_id, target, text = replies[0]
        body = single_reply_text(target, text)
        if len(body) > limits.max_chars:
            return {"root_task_id": root_task_id, "delivery": None, "agent_task_id": None, "sent_entity_ids": [], "skipped": [{"entity_id": entity_id, "reason": "too_large"}]}
        delivered = await deliver_to_task(knowledge_service, submission_service, root_task_id, body)
        return {"root_task_id": root_task_id, "delivery": delivered["delivery"], "agent_task_id": delivered["agent_task_id"], "sent_entity_ids": [entity_id], "skipped": []}
    chosen, deferred, too_large = _fit([(entity_id, reply_block(target, text)) for entity_id, target, text in replies], max_chars)
    skipped += [{"entity_id": entity_id, "reason": "over_budget"} for entity_id in deferred]
    skipped += [{"entity_id": entity_id, "reason": "too_large"} for entity_id in too_large]
    if not chosen:
        return {"root_task_id": root_task_id, "delivery": None, "agent_task_id": None, "sent_entity_ids": [], "skipped": skipped}
    message = _SEPARATOR.join([_INTRO, *[block for _, block in chosen]])
    delivered = await deliver_to_task(knowledge_service, submission_service, root_task_id, message)
    return {
        "root_task_id": root_task_id,
        "delivery": delivered["delivery"],
        "agent_task_id": delivered["agent_task_id"],
        "sent_entity_ids": [entity_id for entity_id, _ in chosen],
        "skipped": skipped,
    }


async def send_plain_replies(knowledge_service: Any, submission_service: Any, replies: List[PlainReply]) -> Dict[str, Any]:
    """Send plain replies, one message per task. A task that fails is reported and the others still go."""
    groups: Dict[str, List[tuple]] = {}
    skipped: List[Dict[str, str]] = []
    seen: set = set()
    for reply in replies:
        if reply.entity_id in seen:
            continue
        seen.add(reply.entity_id)
        text = reply.text.strip()
        if not text:
            skipped.append({"entity_id": reply.entity_id, "reason": "Write a reply before sending it."})
            continue
        if len(text) > MAX_REPLY_CHARS:
            skipped.append({"entity_id": reply.entity_id, "reason": "too_large"})
            continue
        try:
            target = await resolve_reply_target(knowledge_service, reply.entity_id)
            refusal = await _refusal_for_plain_reply(knowledge_service, target)
        except EntityReplyError as error:
            skipped.append({"entity_id": reply.entity_id, "reason": error.detail})
            continue
        if refusal:
            skipped.append({"entity_id": reply.entity_id, "reason": refusal})
            continue
        groups.setdefault(target.root_task_id, []).append((reply.entity_id, target, text))
    sent: List[Dict[str, Any]] = []
    for root_task_id, group in groups.items():
        try:
            outcome = await _send_group(knowledge_service, submission_service, root_task_id, group)
        except EntityReplyError as error:
            skipped += [{"entity_id": entity_id, "reason": error.detail} for entity_id, _, _ in group]
            continue
        except Exception:
            logger.error("Sending replies failed (%s)", root_task_id, exc_info=True)
            skipped += [{"entity_id": entity_id, "reason": "Basil could not deliver these replies. They are still drafts."} for entity_id, _, _ in group]
            continue
        skipped += outcome.pop("skipped")
        if outcome["sent_entity_ids"]:
            sent.append(outcome)
    return {"success": True, "sent": sent, "skipped": skipped}
