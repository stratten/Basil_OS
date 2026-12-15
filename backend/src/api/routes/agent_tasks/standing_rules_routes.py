"""REST routes for Task-Chain and Global Standing Rules."""

from __future__ import annotations

import logging
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Path
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.standing_rules_repository import (
    MAX_GLOBAL_RULES,
    MAX_RULE_BODY_CHARS,
    MAX_RULE_TITLE_CHARS,
    MAX_RULES_PER_CHAIN,
)
from api.dependencies import get_sqlite_knowledge_service
from api.services.agent_processing.lifecycle.runtime.agent_standing_rules_service import (
    AgentStandingRulesService,
)

logger = logging.getLogger(__name__)

# Mounted inside /api/v1/agent-tasks (before history_router)
chain_rules_router = APIRouter()

# Mounted at top level under /api/v1/agent-rules
global_rules_router = APIRouter(prefix="/api/v1/agent-rules", tags=["Agent Standing Rules"])


class StandingRuleCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(default="", max_length=MAX_RULE_TITLE_CHARS)
    body: str = Field(min_length=1, max_length=MAX_RULE_BODY_CHARS)
    enabled: bool = True


class StandingRulePatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_revision: Optional[int] = None
    title: Optional[str] = Field(default=None, max_length=MAX_RULE_TITLE_CHARS)
    body: Optional[str] = Field(default=None, max_length=MAX_RULE_BODY_CHARS)
    enabled: Optional[bool] = None
    state: Optional[str] = None
    sort_order: Optional[int] = None


class StandingRulePromoteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Optional[str] = Field(default=None, max_length=MAX_RULE_TITLE_CHARS)
    body: Optional[str] = Field(default=None, max_length=MAX_RULE_BODY_CHARS)


class StandingRuleAcceptRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Optional[str] = Field(default=None, max_length=MAX_RULE_TITLE_CHARS)
    body: Optional[str] = Field(default=None, max_length=MAX_RULE_BODY_CHARS)
    expected_revision: Optional[int] = None


async def _root_task_id(knowledge_service: SQLiteKnowledgeService, task_id: str) -> str:
    record = await knowledge_service.agent_task_service.get_agent_task(task_id)
    if record is None:
        raise HTTPException(status_code=404, detail=f"AgentTask {task_id} not found")
    return str(getattr(record, "root_task_id", None) or record.id)


def _conflict(current: Dict[str, Any]) -> JSONResponse:
    return JSONResponse(
        status_code=409,
        content={"detail": "This standing rule changed while you were editing it. The latest version is shown.", "current": current},
    )


def _limits_meta() -> Dict[str, int]:
    return {
        "max_rule_title_chars": MAX_RULE_TITLE_CHARS,
        "max_rule_body_chars": MAX_RULE_BODY_CHARS,
        "max_rules_per_chain": MAX_RULES_PER_CHAIN,
        "max_global_rules": MAX_GLOBAL_RULES,
    }


# ------------------------------------------------------------------
# Task-chain standing rules routes (/api/v1/agent-tasks/{agent_task_id}/rules...)
# ------------------------------------------------------------------


@chain_rules_router.get("/{agent_task_id}/rules", summary="List chain and inherited global standing rules for a task chain")
async def get_chain_standing_rules(
    agent_task_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    service = AgentStandingRulesService(knowledge_service)
    snapshot = await service.snapshot_for_root(root_task_id)
    return {**snapshot, "limits": _limits_meta()}


@chain_rules_router.post("/{agent_task_id}/rules", summary="Add a user-authored chain standing rule")
async def create_chain_standing_rule(
    body: StandingRuleCreateRequest,
    agent_task_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    service = AgentStandingRulesService(knowledge_service)
    session = await service.session_for_root(root_task_id, create=True)
    if session is None:
        raise HTTPException(status_code=404, detail="No work session is available for this task chain.")
    try:
        result = await knowledge_service.agent_standing_rules_repository.create_rule(
            scope="chain",
            session_id=session["id"],
            title=body.title,
            body=body.body,
            enabled=body.enabled,
            origin="user",
            state="active",
            source_agent_task_id=agent_task_id,
            actor="user",
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if result.get("rejected"):
        raise HTTPException(status_code=409, detail=result["rejected"])
    await service.publish(scope="chain", root_task_id=root_task_id, agent_task_id=agent_task_id)
    return {"created": True, "rule": result["rule"]}


@chain_rules_router.patch("/{agent_task_id}/rules/{rule_id}", summary="Edit or pause/resume a chain standing rule")
async def patch_chain_standing_rule(
    body: StandingRulePatchRequest,
    agent_task_id: str = Path(...),
    rule_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
):
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    service = AgentStandingRulesService(knowledge_service)
    session = await service.session_for_root(root_task_id, create=False)
    if session is None:
        raise HTTPException(status_code=404, detail="That standing rule no longer exists.")
    changes = body.model_dump(exclude_unset=True)
    expected_revision = changes.pop("expected_revision", None)
    try:
        result = await knowledge_service.agent_standing_rules_repository.update_rule(
            rule_id=rule_id,
            changes=changes,
            actor="user",
            expected_revision=expected_revision,
            scope="chain",
            session_id=session["id"],
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=404, detail="That standing rule no longer exists.")
    if result.get("conflict"):
        return _conflict(result["current"])
    if result.get("changed"):
        await service.publish(scope="chain", root_task_id=root_task_id, agent_task_id=agent_task_id)
    return {"rule": result["rule"], "changed": bool(result.get("changed"))}


@chain_rules_router.delete("/{agent_task_id}/rules/{rule_id}", summary="Delete a chain standing rule")
async def delete_chain_standing_rule(
    agent_task_id: str = Path(...),
    rule_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    service = AgentStandingRulesService(knowledge_service)
    session = await service.session_for_root(root_task_id, create=False)
    if session is None:
        raise HTTPException(status_code=404, detail="That standing rule no longer exists.")
    deleted = await knowledge_service.agent_standing_rules_repository.delete_rule(
        rule_id=rule_id, scope="chain", session_id=session["id"]
    )
    if not deleted:
        raise HTTPException(status_code=404, detail="That standing rule no longer exists.")
    await service.publish(scope="chain", root_task_id=root_task_id, agent_task_id=agent_task_id)
    return {"deleted": True, "rule_id": rule_id}


@chain_rules_router.post("/{agent_task_id}/rules/{rule_id}/undo", summary="One-click undo for an agent-added chain standing rule")
async def undo_chain_standing_rule(
    agent_task_id: str = Path(...),
    rule_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    service = AgentStandingRulesService(knowledge_service)
    session = await service.session_for_root(root_task_id, create=False)
    if session is None:
        raise HTTPException(status_code=404, detail="That standing rule no longer exists.")
    result = await knowledge_service.agent_standing_rules_repository.update_rule(
        rule_id=rule_id,
        changes={"state": "undone", "enabled": False},
        actor="user",
        scope="chain",
        session_id=session["id"],
    )
    if result is None:
        raise HTTPException(status_code=404, detail="That standing rule no longer exists.")
    await service.publish(scope="chain", root_task_id=root_task_id, agent_task_id=agent_task_id)
    return {"rule": result["rule"]}


@chain_rules_router.post("/{agent_task_id}/rules/{rule_id}/accept", summary="Accept a suggested or undone chain standing rule")
async def accept_chain_standing_rule(
    agent_task_id: str = Path(...),
    rule_id: str = Path(...),
    body: Optional[StandingRuleAcceptRequest] = None,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
):
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    service = AgentStandingRulesService(knowledge_service)
    session = await service.session_for_root(root_task_id, create=False)
    if session is None:
        raise HTTPException(status_code=404, detail="That standing rule no longer exists.")
    changes: Dict[str, Any] = {"state": "active", "enabled": True}
    expected_revision: Optional[int] = None
    if body is not None:
        expected_revision = body.expected_revision
        if body.title is not None:
            changes["title"] = body.title
        if body.body is not None:
            changes["body"] = body.body
    try:
        result = await knowledge_service.agent_standing_rules_repository.update_rule(
            rule_id=rule_id,
            changes=changes,
            actor="user",
            expected_revision=expected_revision,
            scope="chain",
            session_id=session["id"],
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=404, detail="That standing rule no longer exists.")
    if result.get("conflict"):
        return _conflict(result["current"])
    await service.publish(scope="chain", root_task_id=root_task_id, agent_task_id=agent_task_id)
    return {"rule": result["rule"]}


@chain_rules_router.post("/{agent_task_id}/rules/{rule_id}/dismiss", summary="Dismiss a suggested chain standing rule")
async def dismiss_chain_standing_rule(
    agent_task_id: str = Path(...),
    rule_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    service = AgentStandingRulesService(knowledge_service)
    session = await service.session_for_root(root_task_id, create=False)
    if session is None:
        raise HTTPException(status_code=404, detail="That standing rule no longer exists.")
    result = await knowledge_service.agent_standing_rules_repository.update_rule(
        rule_id=rule_id,
        changes={"state": "archived", "enabled": False},
        actor="user",
        scope="chain",
        session_id=session["id"],
    )
    if result is None:
        raise HTTPException(status_code=404, detail="That standing rule no longer exists.")
    await service.publish(scope="chain", root_task_id=root_task_id, agent_task_id=agent_task_id)
    return {"rule": result["rule"]}


@chain_rules_router.post("/{agent_task_id}/rules/{rule_id}/promote", summary="Promote a chain standing rule into a global standing rule")
async def promote_chain_standing_rule(
    agent_task_id: str = Path(...),
    rule_id: str = Path(...),
    body: Optional[StandingRulePromoteRequest] = None,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    service = AgentStandingRulesService(knowledge_service)
    session = await service.session_for_root(root_task_id, create=False)
    if session is None:
        raise HTTPException(status_code=404, detail="That standing rule no longer exists.")
    try:
        result = await knowledge_service.agent_standing_rules_repository.promote_chain_rule(
            rule_id=rule_id,
            session_id=session["id"],
            title=body.title if body else None,
            body=body.body if body else None,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=404, detail="That standing rule no longer exists.")
    if result.get("rejected"):
        raise HTTPException(status_code=409, detail=result["rejected"])
    await service.publish(scope="global", root_task_id=root_task_id, agent_task_id=agent_task_id)
    return {"created": True, "rule": result["rule"]}


# ------------------------------------------------------------------
# Global standing rules routes (/api/v1/agent-rules/global...)
# ------------------------------------------------------------------


@global_rules_router.get("/global", summary="List all active, paused, and suggested global standing rules")
async def list_global_standing_rules(
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    rules = await knowledge_service.agent_standing_rules_repository.list_rules(scope="global", include_undone=False)
    counts = AgentStandingRulesService._counts([], rules)
    return {"rules": rules, "counts": counts, "limits": _limits_meta()}


@global_rules_router.post("/global", summary="Create a user-authored global standing rule")
async def create_global_standing_rule(
    body: StandingRuleCreateRequest,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    service = AgentStandingRulesService(knowledge_service)
    try:
        result = await knowledge_service.agent_standing_rules_repository.create_rule(
            scope="global",
            session_id=None,
            title=body.title,
            body=body.body,
            enabled=body.enabled,
            origin="user",
            state="active",
            actor="user",
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if result.get("rejected"):
        raise HTTPException(status_code=409, detail=result["rejected"])
    await service.publish(scope="global")
    return {"created": True, "rule": result["rule"]}


@global_rules_router.patch("/global/{rule_id}", summary="Edit or pause/resume a global standing rule")
async def patch_global_standing_rule(
    body: StandingRulePatchRequest,
    rule_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
):
    service = AgentStandingRulesService(knowledge_service)
    changes = body.model_dump(exclude_unset=True)
    expected_revision = changes.pop("expected_revision", None)
    try:
        result = await knowledge_service.agent_standing_rules_repository.update_rule(
            rule_id=rule_id,
            changes=changes,
            actor="user",
            expected_revision=expected_revision,
            scope="global",
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=404, detail="That global standing rule no longer exists.")
    if result.get("conflict"):
        return _conflict(result["current"])
    if result.get("changed"):
        await service.publish(scope="global")
    return {"rule": result["rule"], "changed": bool(result.get("changed"))}


@global_rules_router.delete("/global/{rule_id}", summary="Delete a global standing rule")
async def delete_global_standing_rule(
    rule_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    service = AgentStandingRulesService(knowledge_service)
    deleted = await knowledge_service.agent_standing_rules_repository.delete_rule(rule_id=rule_id, scope="global")
    if not deleted:
        raise HTTPException(status_code=404, detail="That global standing rule no longer exists.")
    await service.publish(scope="global")
    return {"deleted": True, "rule_id": rule_id}


@global_rules_router.post("/global/{rule_id}/accept", summary="Accept a suggested global standing rule promotion")
async def accept_global_standing_rule(
    rule_id: str = Path(...),
    body: Optional[StandingRuleAcceptRequest] = None,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
):
    service = AgentStandingRulesService(knowledge_service)
    changes: Dict[str, Any] = {"state": "active", "enabled": True}
    expected_revision: Optional[int] = None
    if body is not None:
        expected_revision = body.expected_revision
        if body.title is not None:
            changes["title"] = body.title
        if body.body is not None:
            changes["body"] = body.body
    try:
        result = await knowledge_service.agent_standing_rules_repository.update_rule(
            rule_id=rule_id,
            changes=changes,
            actor="user",
            expected_revision=expected_revision,
            scope="global",
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=404, detail="That global standing rule no longer exists.")
    if result.get("conflict"):
        return _conflict(result["current"])
    await service.publish(scope="global")
    return {"rule": result["rule"]}


@global_rules_router.post("/global/{rule_id}/dismiss", summary="Dismiss a suggested global standing rule promotion")
async def dismiss_global_standing_rule(
    rule_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    service = AgentStandingRulesService(knowledge_service)
    result = await knowledge_service.agent_standing_rules_repository.update_rule(
        rule_id=rule_id,
        changes={"state": "archived", "enabled": False},
        actor="user",
        scope="global",
    )
    if result is None:
        raise HTTPException(status_code=404, detail="That global standing rule no longer exists.")
    await service.publish(scope="global")
    return {"rule": result["rule"]}


__all__ = ["chain_rules_router", "global_rules_router"]
