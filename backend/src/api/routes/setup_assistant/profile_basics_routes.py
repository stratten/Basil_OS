"""The profile facts the guided setup questions collect before the conversation."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from api.services.setup_assistant.profile_basics_store import save_profile_basics

router = APIRouter(prefix="/profile-basics", tags=["Setup Assistant"])


class ProfileBasicsSaveRequest(BaseModel):
    preferred_name: Optional[str] = Field(default=None, max_length=500)
    job_title: Optional[str] = Field(default=None, max_length=500)


class ProfileBasicsSaveResponse(BaseModel):
    saved: bool


@router.post("", response_model=ProfileBasicsSaveResponse)
async def save_profile_basics_route(request: ProfileBasicsSaveRequest) -> ProfileBasicsSaveResponse:
    """Save the answered fields to the profile. Blank fields change nothing, and an empty request saves nothing."""
    try:
        saved = await save_profile_basics(preferred_name=request.preferred_name, job_title=request.job_title)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return ProfileBasicsSaveResponse(saved=saved)
