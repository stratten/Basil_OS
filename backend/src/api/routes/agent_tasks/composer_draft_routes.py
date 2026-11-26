"""Routes for the unsent follow-up and note drafts that belong to an agent task chain.

The web page used to hold these drafts in memory only, so a detached window, a closed window, or a relaunch each started from whatever that one page happened to remember. They are saved on the chain's root task instead, and every window reads them from there.
"""

from __future__ import annotations

import logging
from typing import Dict, List

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService  # type: ignore[import-untyped]
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations.composer_drafts import (  # type: ignore[import-untyped]
    COMPOSER_DRAFT_KINDS,
    MAX_DRAFT_HTML_CHARS,
    MAX_DRAFT_REFERENCE_PATHS,
)
from api.dependencies import get_sqlite_knowledge_service  # type: ignore[import-untyped]

logger = logging.getLogger(__name__)

router = APIRouter()


class ComposerDraftBody(BaseModel):
    html: str = Field("", max_length=MAX_DRAFT_HTML_CHARS)
    reference_paths: List[str] = Field(default_factory=list, max_length=MAX_DRAFT_REFERENCE_PATHS)


class ComposerDraftItem(BaseModel):
    html: str
    reference_paths: List[str]


class ComposerDraftsResponse(BaseModel):
    drafts: Dict[str, ComposerDraftItem]


class ComposerDraftSavedResponse(BaseModel):
    success: bool


@router.get(
    "/composer-drafts/{agent_task_id}",
    response_model=ComposerDraftsResponse,
    summary="Get the unsent drafts for a task chain",
)
async def get_composer_drafts(
    agent_task_id: str,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> ComposerDraftsResponse:
    drafts = await knowledge_service.agent_task_service.get_composer_drafts(agent_task_id)
    if drafts is None:
        raise HTTPException(status_code=404, detail=f"AgentTask {agent_task_id} not found")
    return ComposerDraftsResponse(drafts={kind: ComposerDraftItem(**entry) for kind, entry in drafts.items()})


@router.put(
    "/composer-drafts/{agent_task_id}/{kind}",
    response_model=ComposerDraftSavedResponse,
    summary="Replace one unsent draft for a task chain; an empty draft removes it",
)
async def put_composer_draft(
    agent_task_id: str,
    kind: str,
    body: ComposerDraftBody,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> ComposerDraftSavedResponse:
    if kind not in COMPOSER_DRAFT_KINDS:
        raise HTTPException(status_code=422, detail=f"A draft kind must be one of: {', '.join(COMPOSER_DRAFT_KINDS)}.")
    outcome = await knowledge_service.agent_task_service.set_composer_draft(
        agent_task_id, kind, body.html, body.reference_paths
    )
    if outcome == "not_found":
        raise HTTPException(status_code=404, detail=f"AgentTask {agent_task_id} not found")
    if outcome == "invalid_kind":
        raise HTTPException(status_code=422, detail="Unknown draft kind.")
    return ComposerDraftSavedResponse(success=True)
