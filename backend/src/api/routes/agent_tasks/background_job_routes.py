"""Background job routes: the person's view of, and Stop and Dismiss for, the commands a task chain runs in the background."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.dependencies import get_sqlite_knowledge_service
from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_persistence import (
    KEPT_JOB_MAX_RUNTIME_SECONDS,
)
from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_manager import (
    MAX_TAIL_CHARS,
    clamp_tail_chars,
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


class QuitDecision(BaseModel):
    keep_job_ids: List[str] = Field(default_factory=list, description="The running jobs the person chose to keep alive through the quit. Every other running job is stopped.")


@router.get("/background-jobs/running", summary="List every running background job, for the quit prompt")
async def get_running_background_jobs() -> Dict[str, Any]:
    manager = get_background_job_manager()
    return {
        "jobs": [{**manager.ui_view(job), "root_task_id": job.root_task_id} for job in manager.running_jobs_all()],
        "kept_max_runtime_seconds": KEPT_JOB_MAX_RUNTIME_SECONDS,
    }


@router.post("/background-jobs/quit-decision", summary="Record which running background jobs to keep alive through a quit")
async def post_quit_decision(decision: QuitDecision) -> Dict[str, Any]:
    return {"kept_job_ids": get_background_job_manager().record_quit_decision(decision.keep_job_ids)}


@router.get("/{agent_task_id}/background-jobs", summary="List the background jobs of a task chain")
async def get_background_jobs(
    agent_task_id: str = Path(...),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    return _payload(await _root_task_id(knowledge_service, agent_task_id))


@router.get("/{agent_task_id}/background-jobs/{job_id}/output", summary="Read the end of one background job's output")
async def get_background_job_output(
    agent_task_id: str = Path(...),
    job_id: str = Path(...),
    tail_chars: Optional[int] = Query(None, description="How many trailing characters to return. Defaults to the most the manager allows and is clamped to its range."),
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> Dict[str, Any]:
    root_task_id = await _root_task_id(knowledge_service, agent_task_id)
    manager = get_background_job_manager()
    job = manager.get(root_task_id, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="That background job no longer exists.")
    output, truncated = manager.read_output_tail(job, clamp_tail_chars(tail_chars if tail_chars is not None else MAX_TAIL_CHARS))
    return {"root_task_id": root_task_id, "job": manager.ui_view(job), "output": output, "truncated": truncated}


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
