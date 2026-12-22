"""Reply to a waiting item from the Pensieve graph: a note to a working run, the answer a run waits on, a follow-up, or a checklist decision.

The caller is the user. The assistant can only draft a reply (the `draft_reply` action), so this route is classified human-only.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Path, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from api.dependencies import get_sqlite_knowledge_service
from api.services.entity_graph.entity_reply import (
    MAX_REPLY_CHARS,
    EntityReplyError,
    reply_context,
    send_reply,
    send_staged,
    stage_reply,
    take_back_decision,
    unstage_reply,
)
from api.services.entity_graph.entity_reply_messages import PlainReply, send_plain_replies

router = APIRouter(prefix="/api/v1/graph", tags=["entity-graph"])

MAX_STAGED_BATCH = 200


class EntityReplyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: Optional[str] = Field(default=None, max_length=MAX_REPLY_CHARS * 2)
    answer: Optional[Dict[str, Any]] = None
    proposal_revision: Optional[int] = Field(default=None, ge=1)


class SendStagedRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entity_ids: List[str] = Field(min_length=1, max_length=MAX_STAGED_BATCH)


def _refusal(error: EntityReplyError) -> HTTPException | JSONResponse:
    if error.current is not None:
        return JSONResponse(status_code=error.status_code, content={"detail": error.detail, "current": error.current})
    return HTTPException(status_code=error.status_code, detail=error.detail)


def _submission_service(request: Request) -> Any:
    return getattr(request.app.state, "agent_task_submission_service", None)


class PlainReplyItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entity_id: str = Field(min_length=1)
    text: str = Field(max_length=MAX_REPLY_CHARS * 2)


class SendPlainRepliesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    replies: List[PlainReplyItem] = Field(min_length=1, max_length=MAX_STAGED_BATCH)


@router.get("/entities/{entity_id}/reply-context", summary="How a reply to this item would be delivered")
async def get_entity_reply_context(entity_id: str = Path(...)) -> Dict[str, Any]:
    try:
        return await reply_context(get_sqlite_knowledge_service(), entity_id)
    except EntityReplyError as error:
        refusal = _refusal(error)
        if isinstance(refusal, HTTPException):
            raise refusal from error
        return refusal  # type: ignore[return-value]


@router.post("/entities/{entity_id}/reply", summary="Send the user's reply or decision to a waiting item")
async def post_entity_reply(request: Request, body: EntityReplyRequest, entity_id: str = Path(...)):
    try:
        return await send_reply(
            get_sqlite_knowledge_service(),
            _submission_service(request),
            entity_id,
            text=body.text,
            answer=body.answer,
            proposal_revision=body.proposal_revision,
        )
    except EntityReplyError as error:
        refusal = _refusal(error)
        if isinstance(refusal, HTTPException):
            raise refusal from error
        return refusal


@router.put("/entities/{entity_id}/reply-draft", summary="Stage the user's answer to a checklist proposal without sending it")
async def put_entity_reply_draft(body: EntityReplyRequest, entity_id: str = Path(...)):
    try:
        return await stage_reply(
            get_sqlite_knowledge_service(),
            entity_id,
            answer=body.answer,
            text=body.text,
            proposal_revision=body.proposal_revision,
        )
    except EntityReplyError as error:
        refusal = _refusal(error)
        if isinstance(refusal, HTTPException):
            raise refusal from error
        return refusal


@router.delete("/entities/{entity_id}/reply-draft", summary="Take a staged answer back")
async def delete_entity_reply_draft(entity_id: str = Path(...)):
    try:
        return await unstage_reply(get_sqlite_knowledge_service(), entity_id)
    except EntityReplyError as error:
        refusal = _refusal(error)
        if isinstance(refusal, HTTPException):
            raise refusal from error
        return refusal


@router.post("/entities/{entity_id}/reply-take-back", summary="Take back a submitted decision the agent never read")
async def post_entity_reply_take_back(entity_id: str = Path(...)):
    try:
        return await take_back_decision(get_sqlite_knowledge_service(), entity_id)
    except EntityReplyError as error:
        refusal = _refusal(error)
        if isinstance(refusal, HTTPException):
            raise refusal from error
        return refusal


@router.post("/replies/send-staged", summary="Send the staged decisions together, one message per task")
async def post_send_staged_replies(request: Request, body: SendStagedRequest):
    return await send_staged(get_sqlite_knowledge_service(), _submission_service(request), body.entity_ids)


@router.post("/replies/send-plain", summary="Send plain replies together, one message per task")
async def post_send_plain_replies(request: Request, body: SendPlainRepliesRequest):
    replies = [PlainReply(entity_id=item.entity_id, text=item.text) for item in body.replies]
    return await send_plain_replies(get_sqlite_knowledge_service(), _submission_service(request), replies)
