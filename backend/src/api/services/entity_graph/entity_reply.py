"""Send the user's own reply or decision to a waiting item on the work graph.

A reply goes to an agent task (a note to a working run, an answer to a waiting run, or a follow-up turn once it has finished) or to a checklist item (a staged and submitted decision, or a free message about the item). The assistant never calls this: it can only draft a reply for the user to approve (`draft_reply`), and the route that reaches this module is classified human-only.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from dataclasses import dataclass
from typing import Any, Dict, List, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_decisions import (
    CLOSED_ITEM_STATUSES,
    decision_awaits_agent,
    proposal_state,
)
from api.services.agent_processing.lifecycle.execution_graph.run_note_limits import note_limits_for, too_long_message
from api.services.agent_processing.lifecycle.runtime.agent_checklist_decision_messages import fit_decision_message
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.agent_processing.shared.agent_run_control import run_control_for, run_has_ended

logger = logging.getLogger(__name__)

WAITING_TASK_STATUSES = frozenset({"awaiting_input", "waiting_user", "needs_clarification"})
FINISHED_TASK_STATUSES = frozenset({"completed", "failed", "canceled"})
# A turn in these statuses has not attached its agent loop yet. It is about to, so a reply is held as a note for the loop's first model call instead of starting a second turn beside it.
STARTING_TASK_STATUSES = frozenset({"capturing", "routing"})
MAX_REPLY_CHARS = 20000

# Background resumes and follow-ups outlive the request that started them, so the loop keeps a reference to each until it ends.
_background_deliveries: set[asyncio.Task] = set()


class EntityReplyError(Exception):
    """A refusal the route turns into an HTTP response. `current` carries the latest item when a decision went stale."""

    def __init__(self, status_code: int, detail: str, current: Optional[Dict[str, Any]] = None) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail
        self.current = current


@dataclass(frozen=True)
class ReplyTarget:
    kind: str
    entity_id: str
    display_name: str
    root_task_id: str
    item_id: Optional[str] = None
    session_id: Optional[str] = None


async def resolve_reply_target(knowledge_service: Any, entity_id: str) -> ReplyTarget:
    entity = await knowledge_service.entity_graph_repository.get_entity(entity_id)
    if not entity:
        raise EntityReplyError(404, "That item no longer exists.")
    entity_type = str(entity.get("entity_type") or "")
    metadata = entity.get("metadata") or {}
    display_name = str(entity.get("display_name") or "")
    if entity_type == "agent_task":
        root_task_id = str(metadata.get("root_task_id") or entity.get("source_record_id") or "")
        if not root_task_id:
            raise EntityReplyError(404, "That task has no run to reply to.")
        return ReplyTarget("agent_task", entity_id, display_name, root_task_id)
    if entity_type == "checklist_item":
        session_id = str(metadata.get("session_id") or "")
        item_id = str(entity.get("source_record_id") or "")
        session = await knowledge_service.agent_work_session_repository.get_session(session_id) if session_id else None
        root_task_id = str((session or {}).get("root_task_id") or "")
        if not (item_id and session_id and root_task_id):
            raise EntityReplyError(404, "That checklist item no longer belongs to a task.")
        return ReplyTarget("checklist_item", entity_id, display_name, root_task_id, item_id, session_id)
    raise EntityReplyError(422, "Only agent tasks and checklist items can be replied to.")


async def _latest_turn(knowledge_service: Any, root_task_id: str) -> Any:
    chain = await knowledge_service.agent_task_service.get_agent_task_chain(root_task_id)
    if not chain:
        raise EntityReplyError(404, "That task no longer exists.")
    return chain[-1]


async def _checklist_item(knowledge_service: Any, target: ReplyTarget) -> Optional[Dict[str, Any]]:
    items = await knowledge_service.agent_checklist_repository.list_items(target.session_id)
    return next((item for item in items if item["id"] == target.item_id), None)


def _task_mode(status: str, turn_id: str) -> str:
    if status == "paused":
        return "paused"
    if status in STARTING_TASK_STATUSES:
        return "note"
    if status == "processing" and not run_has_ended(turn_id):
        return "note"
    if status in WAITING_TASK_STATUSES:
        return "answer"
    return "follow_up"


async def reply_context(knowledge_service: Any, entity_id: str) -> Dict[str, Any]:
    """What the reply panel needs: how a reply will be delivered and, for a checklist item, the question being asked."""
    target = await resolve_reply_target(knowledge_service, entity_id)
    turn = await _latest_turn(knowledge_service, target.root_task_id)
    limits = note_limits_for(str(turn.id), target.root_task_id)
    context: Dict[str, Any] = {
        "entity_id": entity_id,
        "entity_type": target.kind,
        "display_name": target.display_name,
        "root_task_id": target.root_task_id,
        "agent_task_id": str(turn.id),
        "task_status": str(turn.status),
        "mode": _task_mode(str(turn.status), str(turn.id)),
        "max_chars": min(limits.max_chars, MAX_REPLY_CHARS),
        "item": None,
    }
    if target.kind == "checklist_item":
        item = await _checklist_item(knowledge_service, target)
        if item is None:
            raise EntityReplyError(404, "That checklist item no longer exists.")
        state = proposal_state(item)
        awaiting = decision_awaits_agent(item)
        context["item"] = item
        # A submitted decision the agent has already acted on is history: the proposal was answered, and the item may be waiting on the user again for a question the agent asked in its own words. It reports as "answered" and replies go through as plain messages about the item.
        context["decision_state"] = "answered" if state == "submitted" and not awaiting else state
        context["can_take_back"] = False
        if awaiting:
            context["mode"] = "submitted"
            # Nothing on a working run will read it later, so the decision is stuck. The user can take it back to staged.
            context["can_take_back"] = _task_mode(str(turn.status), str(turn.id)) != "note"
        elif state and state != "submitted" and item.get("status") not in CLOSED_ITEM_STATUSES:
            context["mode"] = "decision"
    return context


def _start_background(coroutine: Any, description: str) -> None:
    async def _guarded() -> None:
        try:
            await coroutine
        except Exception:
            logger.error("Reply delivery failed (%s)", description, exc_info=True)

    task = asyncio.create_task(_guarded())
    _background_deliveries.add(task)
    task.add_done_callback(_background_deliveries.discard)


async def _resume_waiting_run(submission_service: Any, turn_id: str, text: str) -> None:
    from api.services.agent_processing.lifecycle.runtime.workflow_coordinator import WorkflowCoordinator

    orchestrator = getattr(submission_service, "agent_task_orchestrator", None)
    authorized = getattr(orchestrator, "authorized_provider_delegation_submission_service", None)
    coordinator = WorkflowCoordinator(websocket_manager=submission_service, agent_task_submission_service=authorized)
    await coordinator.resume_workflow(agent_task_id=turn_id, user_response=text)


async def _has_checkpoint(submission_service: Any, turn_id: str) -> bool:
    from api.services.agent_processing.lifecycle.runtime.workflow_coordinator import WorkflowCoordinator

    return await WorkflowCoordinator(websocket_manager=submission_service).checkpoint_workflow_service.has_checkpoint(turn_id)


async def deliver_to_task(
    knowledge_service: Any,
    submission_service: Any,
    root_task_id: str,
    text: str,
    *,
    decision_item_ids: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Put the user's words in front of the chain, whatever state it is in: as a note to a working run, as the answer a waiting run asks for, or as a follow-up turn. A follow-up on a chain whose run is paused replaces that run, which carries its work forward, so a reply is never refused for the run's state.

    `decision_item_ids` names the checklist items whose decisions the text carries. When the text goes out as a note and the user takes the note back before the run reads it, those decisions return to staged.
    """
    if submission_service is None:
        raise EntityReplyError(503, "Agent task submission service not available.")
    turn = await _latest_turn(knowledge_service, root_task_id)
    turn_id, status = str(turn.id), str(turn.status)
    limits = note_limits_for(turn_id, root_task_id)
    if len(text) > limits.max_chars:
        raise EntityReplyError(422, too_long_message(len(text), limits))
    mode = _task_mode(status, turn_id)
    if mode == "note":
        queued = run_control_for(turn_id).enqueue(
            text,
            hold_until_attached=True,
            display_text=text,
            attachment_count=0,
            decision_item_ids=decision_item_ids or (),
        )
        if queued is None:
            raise EntityReplyError(409, "Basil could not take your note. Try sending it again.")
        return {"delivery": "note", "agent_task_id": turn_id, "message_id": queued.message_id}
    if mode == "answer" and await _has_checkpoint(submission_service, turn_id):
        _start_background(_resume_waiting_run(submission_service, turn_id, text), f"answer {turn_id}")
        return {"delivery": "answer", "agent_task_id": turn_id, "message_id": None}
    new_turn_id = str(uuid.uuid4())
    _start_background(
        submission_service.process_agent_task_direct(
            agent_task=text,
            display_prompt_markdown=text,
            agent_task_id=new_turn_id,
            root_task_id=root_task_id,
            previous_task_id=turn_id,
        ),
        f"follow-up {new_turn_id}",
    )
    return {"delivery": "follow_up", "agent_task_id": new_turn_id, "message_id": None}


async def _stage_decision(knowledge_service: Any, target: ReplyTarget, answer: Dict[str, Any], proposal_revision: int) -> Dict[str, Any]:
    """Save the user's answer on the checklist item as staged, and tell the checklist panels. Returns the staged result."""
    repository = knowledge_service.agent_checklist_repository
    try:
        staged = await repository.stage_decision(
            session_id=target.session_id, item_id=target.item_id, answer=answer, proposal_revision=proposal_revision,
            expected_revision=None, agent_task_id=target.root_task_id,
        )
    except ValueError as error:
        raise EntityReplyError(422, str(error)) from error
    if staged is None:
        raise EntityReplyError(404, "That checklist item no longer exists.")
    if staged.get("conflict"):
        raise EntityReplyError(409, "This changed while you were editing it. The latest version is shown.", staged["current"])
    if staged.get("error"):
        raise EntityReplyError(409, str(staged["error"]))
    return staged


def _checklist_ids(target: ReplyTarget) -> Dict[str, str]:
    return {"root_task_id": target.root_task_id, "agent_task_id": target.root_task_id}


async def _send_decision(
    knowledge_service: Any,
    submission_service: Any,
    target: ReplyTarget,
    answer: Dict[str, Any],
    proposal_revision: int,
) -> Dict[str, Any]:
    repository = knowledge_service.agent_checklist_repository
    service = AgentChecklistService(knowledge_service)
    ids = _checklist_ids(target)
    staged = await _stage_decision(knowledge_service, target, answer, proposal_revision)
    turn = await _latest_turn(knowledge_service, target.root_task_id)
    limits = note_limits_for(str(turn.id), target.root_task_id)
    fit = fit_decision_message([staged["item"]], limits.max_chars)
    if fit.message is None:
        await repository.unstage_decision(session_id=target.session_id, item_id=target.item_id, agent_task_id=target.root_task_id)
        raise EntityReplyError(422, "That answer is longer than this run's model can take. Shorten it and send it again.")
    submitted = await repository.submit_decisions(
        session_id=target.session_id, item_ids=[target.item_id], agent_task_id=target.root_task_id,
    )
    if not submitted["submitted"]:
        raise EntityReplyError(409, "That decision could not be submitted. Check the item and try again.")
    await service.publish(target.session_id, ids)
    try:
        delivered = await deliver_to_task(
            knowledge_service, submission_service, target.root_task_id, fit.message["text"], decision_item_ids=fit.message["item_ids"],
        )
    except Exception:
        # The words never reached the run, so the decision goes back to staged and the user can send it again.
        await repository.revert_decisions(session_id=target.session_id, item_ids=[target.item_id], agent_task_id=target.root_task_id)
        await service.publish(target.session_id, ids)
        raise
    return {**delivered, "decision": True}


async def send_reply(
    knowledge_service: Any,
    submission_service: Any,
    entity_id: str,
    *,
    text: Optional[str],
    answer: Optional[Dict[str, Any]],
    proposal_revision: Optional[int],
) -> Dict[str, Any]:
    target = await resolve_reply_target(knowledge_service, entity_id)
    clean_text = (text or "").strip()
    if len(clean_text) > MAX_REPLY_CHARS:
        raise EntityReplyError(422, f"That reply is {len(clean_text)} characters and the limit is {MAX_REPLY_CHARS}.")
    if target.kind == "agent_task":
        if not clean_text:
            raise EntityReplyError(422, "Write a reply before sending it.")
        delivered = await deliver_to_task(knowledge_service, submission_service, target.root_task_id, clean_text)
        return {"success": True, **delivered, "decision": False}
    item = await _checklist_item(knowledge_service, target)
    if item is None:
        raise EntityReplyError(404, "That checklist item no longer exists.")
    state = proposal_state(item)
    # A reply is never refused for the item's state. While a decision is with the agent, or after the agent has acted on it, words go through as a message about the item.
    if state and state != "submitted" and item.get("status") not in CLOSED_ITEM_STATUSES:
        decided = answer if answer is not None else ({"selected": [], "text": clean_text} if clean_text else None)
        if decided is None:
            raise EntityReplyError(422, "Choose an answer or write one before sending.")
        revision = proposal_revision if proposal_revision is not None else int((item.get("proposal") or {}).get("revision") or 0)
        delivered = await _send_decision(knowledge_service, submission_service, target, decided, revision)
        return {"success": True, **delivered}
    if not clean_text:
        raise EntityReplyError(422, "Write a reply before sending it.")
    framed = f'About your checklist item "{target.display_name}": {clean_text}'
    delivered = await deliver_to_task(knowledge_service, submission_service, target.root_task_id, framed)
    return {"success": True, **delivered, "decision": False}


async def _decision_target(knowledge_service: Any, entity_id: str) -> ReplyTarget:
    target = await resolve_reply_target(knowledge_service, entity_id)
    if target.kind != "checklist_item":
        raise EntityReplyError(422, "Only a decision on a checklist item can be staged.")
    return target


async def stage_reply(
    knowledge_service: Any, entity_id: str, *, answer: Optional[Dict[str, Any]], text: Optional[str], proposal_revision: Optional[int],
) -> Dict[str, Any]:
    """Keep the user's answer to a checklist proposal as a draft on the item. Nothing reaches the agent until the staged decisions are sent."""
    target = await _decision_target(knowledge_service, entity_id)
    item = await _checklist_item(knowledge_service, target)
    if item is None:
        raise EntityReplyError(404, "That checklist item no longer exists.")
    state = proposal_state(item)
    if state is None or item.get("status") in CLOSED_ITEM_STATUSES:
        raise EntityReplyError(422, "There is no open proposal on this item to answer.")
    if state == "submitted":
        raise EntityReplyError(409, "This proposal already has your decision. Reply to the item instead.")
    clean_text = (text or "").strip()
    decided = answer if answer is not None else ({"selected": [], "text": clean_text} if clean_text else None)
    if decided is None:
        raise EntityReplyError(422, "Choose an answer or write one before staging it.")
    revision = proposal_revision if proposal_revision is not None else int((item.get("proposal") or {}).get("revision") or 0)
    staged = await _stage_decision(knowledge_service, target, decided, revision)
    await AgentChecklistService(knowledge_service).publish(target.session_id, _checklist_ids(target))
    return {"success": True, "staged": True, "item": staged["item"]}


async def unstage_reply(knowledge_service: Any, entity_id: str) -> Dict[str, Any]:
    """Take a staged answer back off the item."""
    target = await _decision_target(knowledge_service, entity_id)
    result = await knowledge_service.agent_checklist_repository.unstage_decision(
        session_id=target.session_id, item_id=target.item_id, agent_task_id=target.root_task_id,
    )
    if result is None:
        raise EntityReplyError(404, "That checklist item no longer exists.")
    if result.get("error"):
        raise EntityReplyError(409, str(result["error"]))
    if result.get("changed"):
        await AgentChecklistService(knowledge_service).publish(target.session_id, _checklist_ids(target))
    return {"success": True, "changed": bool(result.get("changed")), "item": result["item"]}


async def take_back_decision(knowledge_service: Any, entity_id: str) -> Dict[str, Any]:
    """Return a submitted decision nobody will read to staged, so the user can edit or resend it.

    A decision is stuck when it was marked submitted, the agent never acted on it, and no run is working that could still read it, such as after the app quit mid-delivery. A working run may still read it, so that is refused.
    """
    target = await _decision_target(knowledge_service, entity_id)
    item = await _checklist_item(knowledge_service, target)
    if item is None:
        raise EntityReplyError(404, "That checklist item no longer exists.")
    if not decision_awaits_agent(item):
        raise EntityReplyError(409, "There is no decision on this item waiting for the agent.")
    turn = await _latest_turn(knowledge_service, target.root_task_id)
    if _task_mode(str(turn.status), str(turn.id)) == "note":
        raise EntityReplyError(409, "The agent is still working and may read your decision. Wait for it to finish, or send a note.")
    result = await knowledge_service.agent_checklist_repository.revert_decisions(
        session_id=target.session_id, item_ids=[str(target.item_id)], agent_task_id=target.root_task_id,
    )
    if not result["reverted"]:
        raise EntityReplyError(409, "That decision could not be taken back.")
    await AgentChecklistService(knowledge_service).publish(target.session_id, _checklist_ids(target))
    return {"success": True, "item": result["reverted"][0]}


async def _send_staged_group(
    knowledge_service: Any,
    submission_service: Any,
    session_id: str,
    root_task_id: str,
    entity_by_item: Dict[str, str],
) -> Dict[str, Any]:
    """Send one task's staged decisions together as a single message. What does not fit stays staged."""
    repository = knowledge_service.agent_checklist_repository
    service = AgentChecklistService(knowledge_service)
    ids = {"root_task_id": root_task_id, "agent_task_id": root_task_id}
    turn = await _latest_turn(knowledge_service, root_task_id)
    limits = note_limits_for(str(turn.id), root_task_id)
    listed = {item["id"]: item for item in await repository.list_items(session_id)}
    skipped: List[Dict[str, str]] = []
    candidates = []
    for item_id, entity_id in entity_by_item.items():
        item = listed.get(item_id)
        if item is not None and proposal_state(item) == "staged":
            candidates.append(item)
        else:
            skipped.append({"entity_id": entity_id, "reason": "not_staged"})
    chosen = fit_decision_message(candidates, limits.max_chars)
    held_back = set(chosen.deferred_ids) | set(chosen.too_large_ids)
    result = await repository.submit_decisions(
        session_id=session_id, item_ids=[item["id"] for item in candidates if item["id"] not in held_back], agent_task_id=root_task_id,
    )
    final = fit_decision_message(result["submitted"], limits.max_chars)
    late = [*final.deferred_ids, *final.too_large_ids]
    if late:
        await repository.revert_decisions(session_id=session_id, item_ids=late, agent_task_id=root_task_id)
    if result["submitted"]:
        await service.publish(session_id, ids)
    skipped += [{"entity_id": entity_by_item[i], "reason": "over_budget"} for i in [*chosen.deferred_ids, *final.deferred_ids]]
    skipped += [{"entity_id": entity_by_item[i], "reason": "too_large"} for i in [*chosen.too_large_ids, *final.too_large_ids]]
    skipped += [{"entity_id": entity_by_item[entry["item_id"]], "reason": str(entry["reason"])} for entry in result["skipped"] if entry["item_id"] in entity_by_item]
    if final.message is None:
        return {"root_task_id": root_task_id, "delivery": None, "agent_task_id": None, "sent_entity_ids": [], "skipped": skipped}
    try:
        delivered = await deliver_to_task(
            knowledge_service, submission_service, root_task_id, final.message["text"], decision_item_ids=final.message["item_ids"],
        )
    except Exception:
        await repository.revert_decisions(session_id=session_id, item_ids=final.message["item_ids"], agent_task_id=root_task_id)
        await service.publish(session_id, ids)
        raise
    return {
        "root_task_id": root_task_id,
        "delivery": delivered["delivery"],
        "agent_task_id": delivered["agent_task_id"],
        "sent_entity_ids": [entity_by_item[i] for i in final.message["item_ids"] if i in entity_by_item],
        "skipped": skipped,
    }


async def send_staged(knowledge_service: Any, submission_service: Any, entity_ids: List[str]) -> Dict[str, Any]:
    """Send every staged checklist decision among `entity_ids`, one message per task. A task that fails is reported and the others still go."""
    groups: Dict[tuple, Dict[str, str]] = {}
    skipped: List[Dict[str, str]] = []
    for entity_id in dict.fromkeys(entity_ids):
        try:
            target = await _decision_target(knowledge_service, entity_id)
        except EntityReplyError as error:
            skipped.append({"entity_id": entity_id, "reason": error.detail})
            continue
        groups.setdefault((target.session_id, target.root_task_id), {})[str(target.item_id)] = entity_id
    sent: List[Dict[str, Any]] = []
    for (session_id, root_task_id), entity_by_item in groups.items():
        try:
            outcome = await _send_staged_group(knowledge_service, submission_service, str(session_id), str(root_task_id), entity_by_item)
        except EntityReplyError as error:
            skipped += [{"entity_id": entity_id, "reason": error.detail} for entity_id in entity_by_item.values()]
            continue
        except Exception:
            logger.error("Sending staged decisions failed (%s)", root_task_id, exc_info=True)
            skipped += [{"entity_id": entity_id, "reason": "Basil could not deliver these decisions. They are still staged."} for entity_id in entity_by_item.values()]
            continue
        skipped += outcome.pop("skipped")
        if outcome["sent_entity_ids"]:
            sent.append(outcome)
    return {"success": True, "sent": sent, "skipped": skipped}
