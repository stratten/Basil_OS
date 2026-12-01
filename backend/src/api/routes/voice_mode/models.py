"""Request and response models for the Voice Mode routes."""

from __future__ import annotations

from typing import Any, Optional

from pydantic import BaseModel, ConfigDict, Field

from api.services.voice_mode.settings_store import VoiceSettings


class PackStatusModel(BaseModel):
    state: str
    progress: float
    bytes_done: int
    bytes_total: int
    error: Optional[str] = None


class CapabilitiesModel(BaseModel):
    local_asr: bool
    local_reasoning: bool
    ambient_allowed: bool
    ambient_blockers: list[str]


class VoiceStatusResponse(BaseModel):
    pack: PackStatusModel
    settings: VoiceSettings
    enrolled: bool
    capabilities: CapabilitiesModel
    session_active: bool
    voices: list[str]


class TranscriptLineModel(BaseModel):
    id: str = ""
    role: str
    text: str
    at: float


class ActionLineModel(BaseModel):
    id: str
    label: str
    status: str
    at: float
    task_id: Optional[str] = None
    task_status: Optional[str] = None


class ApprovalWaitingModel(BaseModel):
    approval_id: str
    summary: str
    reason: str
    by_voice: bool = False


class LiveSessionResponse(BaseModel):
    """The hydration snapshot for the live pane. `revision` is the revision of the last event it includes, so a client applies only the events after it."""

    active: bool
    revision: int = 0
    phase: str = "idle"
    thinking: bool = False
    watching: list[str] = Field(default_factory=list)
    transcript: list[TranscriptLineModel] = Field(default_factory=list)
    actions: list[ActionLineModel] = Field(default_factory=list)
    question: Optional[str] = None
    approvals: list[ApprovalWaitingModel] = Field(default_factory=list)


class OpenTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    task_id: str = Field(min_length=1, max_length=200)


class SettingsUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: Optional[bool] = None
    entry_mode: Optional[str] = None
    voice: Optional[str] = None
    speech_rate: Optional[float] = None
    speak_task_completions: Optional[bool] = None
    announce_approvals: Optional[bool] = None
    listening_model: Optional[str] = Field(default=None, max_length=200)
    orchestrator_model: Optional[str] = Field(default=None, max_length=200)
    spoken_approvals: Optional[bool] = None
    shadow_mode: Optional[bool] = None
    speaker_accept_threshold: Optional[float] = None
    speaker_reject_threshold: Optional[float] = None
    engagement_window_seconds: Optional[int] = None


class ShadowLogResponse(BaseModel):
    count: int
    records: list[dict[str, Any]]


class PreviewRequest(BaseModel):
    voice: str
    text: str = Field(min_length=1, max_length=300)
