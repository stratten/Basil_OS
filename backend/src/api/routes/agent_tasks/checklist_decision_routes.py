"""Checklist decision routes: the user answers an agent proposal on a checklist item, stages several, and submits them together.

Submitting only marks the decisions as submitted and returns the self-contained messages to deliver. The client delivers them through the composer's existing note and follow-up paths and calls revert for any message that failed to send.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel, ConfigDict, Field

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_decisions import proposal_state
from api.dependencies import get_sqlite_knowledge_service
from api.services.agent_processing.lifecycle.execution_graph.run_note_limits import note_limits_for
from api.services.agent_processing.lifecycle.runtime.agent_checklist_decision_messages import fit_decision_message
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService

from .checklist_routes import _conflict, _ids, _root_task_id

router = APIRouter()

MAX_DECISION_BATCH = 200
_NO_ITEM = "That checklist item no longer exists."


class ChecklistDecisionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    proposal_revision: int = Field(ge=1)
    answer: Dict[str, Any]
    expected_revision: Optional[int] = None


class ChecklistDecisionBatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item_ids: List[str] = Field(min_length=1, max_length=MAX_DECISION_BATCH)


async def _session(service: AgentChecklistService, root_task_id: str) -> Dict[str, Any]:
    session = await service.session_for_root(root_task_id, create=False)
    if session is None:
        raise HTTPException(status_code=404, detail=_NO_ITEM)
    return session


@router.put("/{agent_task_id}/checklist/items/{item_id}/decision", summary="Stage the user's answer to a proposal")
async def stage_checklist_decision(
    body: ChecklistDecisionRequest,
    agent_task_id: str = Path(...),
    item_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
):
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    service = AgentChecklistService(knowledge_service)
    session = await _session(service, root_task_id)
    try:
        result = await knowledge_service.agent_checklist_repository.stage_decision(
            session_id=session["id"], item_id=item_id, answer=body.answer, proposal_revision=body.proposal_revision,
            expected_revision=body.expected_revision, agent_task_id=root_task_id,
        )
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    if result is None:
        raise HTTPException(status_code=404, detail=_NO_ITEM)
    if result.get("conflict"):
        return _conflict(result["current"])
    if result.get("error"):
        raise HTTPException(status_code=409, detail=result["error"])
    await service.publish(session["id"], _ids(root_task_id))
    return {"item": result["item"]}


@router.delete("/{agent_task_id}/checklist/items/{item_id}/decision", summary="Remove a staged answer")
async def unstage_checklist_decision(
    agent_task_id: str = Path(...),
    item_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    service = AgentChecklistService(knowledge_service)
    session = await _session(service, root_task_id)
    result = await knowledge_service.agent_checklist_repository.unstage_decision(
        session_id=session["id"], item_id=item_id, agent_task_id=root_task_id,
    )
    if result is None:
        raise HTTPException(status_code=404, detail=_NO_ITEM)
    if result.get("error"):
        raise HTTPException(status_code=409, detail=result["error"])
    if result.get("changed"):
        await service.publish(session["id"], _ids(root_task_id))
    return {"item": result["item"], "changed": bool(result.get("changed"))}


@router.post("/{agent_task_id}/checklist/decisions/submit", summary="Submit staged decisions and return the message to deliver")
async def submit_checklist_decisions(
    body: ChecklistDecisionBatchRequest,
    agent_task_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    """Submit as many of the staged decisions as fit in one message for the run's model.

    The ones that do not fit are never marked submitted. They stay staged and come back in `skipped` with the reason "over_budget" (a later submit can take them) or "too_large" (even alone they are more than this model can take).
    """
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    service = AgentChecklistService(knowledge_service)
    session = await _session(service, root_task_id)
    repository = knowledge_service.agent_checklist_repository
    limits = note_limits_for(agent_task_id, root_task_id)
    wanted = list(dict.fromkeys(body.item_ids))
    listed = {item["id"]: item for item in await repository.list_items(session["id"])}
    candidates = [listed[item_id] for item_id in wanted if item_id in listed and proposal_state(listed[item_id]) == "staged"]
    chosen = fit_decision_message(candidates, limits.max_chars)
    held_back = set(chosen.deferred_ids) | set(chosen.too_large_ids)
    result = await repository.submit_decisions(
        session_id=session["id"], item_ids=[item_id for item_id in wanted if item_id not in held_back], agent_task_id=root_task_id,
    )
    skipped = list(result["skipped"])
    # Fit again on what was actually submitted, in case an answer changed between the read and the write. Anything that no longer fits goes back to staged.
    final = fit_decision_message(result["submitted"], limits.max_chars)
    late = [*final.deferred_ids, *final.too_large_ids]
    if late:
        await repository.revert_decisions(session_id=session["id"], item_ids=late, agent_task_id=root_task_id)
    if result["submitted"]:
        await service.publish(session["id"], _ids(root_task_id))
    over_budget = [*chosen.deferred_ids, *final.deferred_ids]
    too_large = [*chosen.too_large_ids, *final.too_large_ids]
    skipped += [{"item_id": item_id, "reason": "over_budget"} for item_id in over_budget]
    skipped += [{"item_id": item_id, "reason": "too_large"} for item_id in too_large]
    return {"messages": [final.message] if final.message else [], "skipped": skipped, "limit_chars": limits.max_chars}


@router.post("/{agent_task_id}/checklist/decisions/revert", summary="Return submitted decisions to staged after a failed delivery")
async def revert_checklist_decisions(
    body: ChecklistDecisionBatchRequest,
    agent_task_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    service = AgentChecklistService(knowledge_service)
    session = await _session(service, root_task_id)
    result = await knowledge_service.agent_checklist_repository.revert_decisions(
        session_id=session["id"], item_ids=body.item_ids, agent_task_id=root_task_id,
    )
    if result["reverted"]:
        await service.publish(session["id"], _ids(root_task_id))
    return {"reverted": [item["id"] for item in result["reverted"]], "skipped": result["skipped"]}
