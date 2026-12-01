"""Background job routes: the person's view of, and Stop and Dismiss for, the commands a task chain runs in the background."""

from __future__ import annotations

from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException, Path

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.dependencies import get_sqlite_knowledge_service
from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_manager import (
    get_background_job_manager,
)

router = APIRouter()


async def _root_task_id(knowledge_service: SQLiteKnowledgeService, task_id: str) -> str:
    """Any task of a chain resolves to the chain's root, which owns the chain's background jobs."""
    record = await knowledge_service.agent_task_service.get_agent_task(task_id)
    if record is None:
        raise HTTPException(status_code=404, detail=f"AgentTask {task_id} not found")
    return str(getattr(record, "root_task_id", None) or record.id)


def _payload(root_task_id: str) -> Dict[str, Any]:
    return {"root_task_id": root_task_id, "jobs": get_background_job_manager().ui_snapshot(root_task_id)}


@router.get("/{agent_task_id}/background-jobs", summary="List the background jobs of a task chain")
async def get_background_jobs(
    agent_task_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    return _payload(await _root_task_id(knowledge_service, agent_task_id))


@router.post("/{agent_task_id}/background-jobs/{job_id}/stop", summary="Stop one background job of a task chain")
async def stop_background_job(
    agent_task_id: str = Path(...),
    job_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    job = await get_background_job_manager().stop(root_task_id, job_id, by_user=True)
    if job is None:
        raise HTTPException(status_code=404, detail="That background job no longer exists.")
    return _payload(root_task_id)


@router.post("/{agent_task_id}/background-jobs/{job_id}/dismiss", summary="Hide a finished background job of a task chain")
async def dismiss_background_job(
    agent_task_id: str = Path(...),
    job_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    manager = get_background_job_manager()
    job = manager.get(root_task_id, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="That background job no longer exists.")
    if job.is_running:
        raise HTTPException(status_code=409, detail="A running background job cannot be dismissed. Stop it first.")
    manager.dismiss(root_task_id, job_id)
    return _payload(root_task_id)
