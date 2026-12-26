"""Routes for a task chain's independence level.

Reading the level is open to the task windows. Changing it needs the host credential, which only the native app holds, so an agent that can reach the local API cannot raise or lower its own level. The level is a soft setting that changes the agent's prompt and grants no permission, so changing it asks the user nothing.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from api.core.security.backend_request_guard import require_host_credential
from api.dependencies import get_sqlite_knowledge_service
from api.services.agent_processing.lifecycle.runtime.agent_independence_prompt import (
    clean_root_task_id,
    effective_level,
    settings_default_level,
    write_chain_level,
)

logger = logging.getLogger(__name__)

router = APIRouter()

IndependenceLevel = Literal["careful", "balanced", "independent"]


class TaskIndependenceRequest(BaseModel):
    level: IndependenceLevel


class TaskIndependenceResponse(BaseModel):
    level: IndependenceLevel
    source: Literal["chain", "default"]
    default_level: IndependenceLevel


def _db_path() -> str:
    return get_sqlite_knowledge_service().agent_checklist_repository.db_path


def _clean_root_task_id(root_task_id: str) -> str:
    cleaned = clean_root_task_id(root_task_id)
    if cleaned is None:
        raise HTTPException(status_code=400, detail="A task id is required.")
    return cleaned


@router.get("/independence/{root_task_id}", response_model=TaskIndependenceResponse)
async def get_task_independence(root_task_id: str) -> TaskIndependenceResponse:
    task_id = _clean_root_task_id(root_task_id)
    level, source = await asyncio.to_thread(effective_level, _db_path(), task_id)
    return TaskIndependenceResponse(level=level, source=source, default_level=settings_default_level())


@router.put(
    "/independence/{root_task_id}",
    response_model=TaskIndependenceResponse,
    dependencies=[Depends(require_host_credential)],
)
async def set_task_independence(root_task_id: str, payload: TaskIndependenceRequest) -> TaskIndependenceResponse:
    task_id = _clean_root_task_id(root_task_id)
    await asyncio.to_thread(write_chain_level, _db_path(), task_id, payload.level)
    logger.info("Independence level for task %s set to %s", task_id, payload.level)
    return TaskIndependenceResponse(level=payload.level, source="chain", default_level=settings_default_level())
