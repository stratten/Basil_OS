"""Route that records the user has looked at an agent task chain.

The map and the list flag a chain with a blue dot when it changed after the last time it was opened. Opening it, acting on it, or selecting it in the inspector calls this route to clear the dot for good, so the flag survives a relaunch and is the same in every window.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService  # type: ignore[import-untyped]
from api.dependencies import get_sqlite_knowledge_service  # type: ignore[import-untyped]

router = APIRouter()


class ViewedResponse(BaseModel):
    success: bool


@router.put(
    "/viewed/{agent_task_id}",
    response_model=ViewedResponse,
    summary="Record that a task chain was just viewed, clearing its unread flag",
)
async def mark_viewed(
    agent_task_id: str,
    knowledge_service: SQLiteKnowledgeService = Depends(get_sqlite_knowledge_service),
) -> ViewedResponse:
    outcome = await knowledge_service.agent_task_service.mark_agent_task_chain_viewed(agent_task_id)
    if outcome == "not_found":
        raise HTTPException(status_code=404, detail=f"AgentTask {agent_task_id} not found")
    return ViewedResponse(success=True)
