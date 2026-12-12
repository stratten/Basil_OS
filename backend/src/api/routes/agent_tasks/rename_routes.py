"""Rename an agent task chain from the sidebar."""

import logging

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations.rename_operations import (
    normalize_task_title,
)
from api.dependencies import get_agent_task_submission_service, get_sqlite_knowledge_service
from api.services.agent_processing.lifecycle.submission import AgentTaskSubmissionService

logger = logging.getLogger(__name__)

router = APIRouter()


class RenameAgentTaskRequest(BaseModel):
    """The title the person typed. Surrounding and repeated whitespace is collapsed and the length is capped by the server."""

    title: str = Field(..., max_length=2000)


class RenameAgentTaskResponse(BaseModel):
    """The title that was saved, after the server cleaned it up."""

    success: bool
    title: str


@router.post("/{agent_task_id}/title", response_model=RenameAgentTaskResponse, summary="Rename AgentTask chain")
async def rename_agent_task(
    agent_task_id: str,
    request: RenameAgentTaskRequest,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
    submission_service: AgentTaskSubmissionService = Depends(get_agent_task_submission_service),
) -> RenameAgentTaskResponse:
    """Give the whole chain containing this task a title of the person's choosing.

    A blank title is refused with 422, because the sidebar would have nothing to show. The title is kept over the generated one even while that is still being written. Windows that already show the task learn the new title through the same `agent_task_title` event the generated title uses.
    """
    title = normalize_task_title(request.title)
    if not title:
        raise HTTPException(status_code=422, detail="A task title cannot be blank.")
    try:
        outcome, root_task_id = await knowledge_service.agent_task_service.rename_agent_task_chain(agent_task_id, title)
        if outcome == "not_found" or not root_task_id:
            raise HTTPException(status_code=404, detail=f"AgentTask {agent_task_id} not found")
        try:
            await submission_service.broadcast(
                {"event_type": "agent_task_title", "agent_task_id": root_task_id, "title": title, "custom": True}
            )
        except Exception as broadcast_error:
            # The title is saved; other windows pick it up the next time they load the list.
            logger.warning("Could not tell other windows about the new title for %s: %s", root_task_id, broadcast_error)
        return RenameAgentTaskResponse(success=True, title=title)
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error renaming agent_task: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Error renaming agent_task: {str(e)}")
