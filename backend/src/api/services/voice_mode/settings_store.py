"""Voice settings and voice state, each a small JSON file written atomically."""

from __future__ import annotations

import json
import logging
import os
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from api.core.atomic_text import atomic_write_text

from . import paths
from .pack_manifest import ALLOWED_VOICES, DEFAULT_VOICE
from .session_digest import SessionDigest

logger = logging.getLogger(__name__)

ENTRY_MODES = ("wake_word", "ambient")
COMMITMENT_MAX_AGE_SECONDS = 7 * 24 * 3600
MAX_COMMITMENTS = 20
LEGACY_SETTING_KEYS = frozenset({"orchestrator_selected_model", "orchestrator_enabled", "understanding_model"})
LEGACY_STATE_KEYS = frozenset({"voice_conversation_id", "voice_conversation_last_used"})


class VoiceSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int = 1
    enabled: bool = False
    entry_mode: str = "wake_word"
    voice: str = DEFAULT_VOICE
    speech_rate: float = Field(default=1.0, ge=0.7, le=1.3)
    speak_task_completions: bool = True
    announce_approvals: bool = True
    # The reasoning model for each of the two roles, as a registry id. Empty means Automatic, which is a model on this Mac. Any valid model may be chosen, including a provider model.
    listening_model: str = Field(default="", max_length=200)
    orchestrator_model: str = Field(default="", max_length=200)
    spoken_approvals: bool = False
    shadow_mode: bool = True
    speaker_accept_threshold: float = Field(default=0.50, ge=0.0, le=1.0)
    speaker_reject_threshold: float = Field(default=0.35, ge=0.0, le=1.0)
    engagement_window_seconds: int = Field(default=20, ge=5, le=60)

    @model_validator(mode="before")
    @classmethod
    def _migrate_legacy_keys(cls, data: Any) -> Any:
        """Drop the settings earlier versions stored so a stored file still loads. The first version had one switch, orchestrator_selected_model, meaning "use my main reasoning model": turning it on becomes that model chosen for the orchestrator. The orchestrator is now the only way Voice Mode acts, so orchestrator_enabled and the understanding model no longer exist."""
        if not isinstance(data, dict) or not LEGACY_SETTING_KEYS.intersection(data):
            return data
        migrated = {key: value for key, value in data.items() if key not in LEGACY_SETTING_KEYS}
        if data.get("orchestrator_selected_model") is True and not migrated.get("orchestrator_model"):
            try:
                from api.core.models.preferences import Preferences

                migrated["orchestrator_model"] = (Preferences.load().models.reasoning_model or "").strip()
            except Exception:
                logger.warning("Could not carry the old orchestrator model switch over; the orchestrator will use Automatic", exc_info=True)
        return migrated

    @field_validator("listening_model", "orchestrator_model")
    @classmethod
    def _strip_model_id(cls, value: str) -> str:
        return value.strip()

    @model_validator(mode="after")
    def _check_values(self) -> "VoiceSettings":
        if self.entry_mode not in ENTRY_MODES:
            raise ValueError(f"entry_mode must be one of {ENTRY_MODES}")
        if self.voice not in ALLOWED_VOICES:
            raise ValueError(f"voice must be one of {ALLOWED_VOICES}")
        if self.speaker_reject_threshold > self.speaker_accept_threshold:
            raise ValueError("speaker_reject_threshold must not exceed speaker_accept_threshold")
        return self


class VoiceState(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int = 1
    # Tasks an earlier version created for quick questions. Nothing creates them now; the list stays so the start-up sweep can archive any that remain.
    ephemeral_task_ids: dict[str, str] = Field(default_factory=dict)
    commitments: dict[str, str] = Field(default_factory=dict)
    session_digest: Optional[SessionDigest] = None

    @model_validator(mode="before")
    @classmethod
    def _drop_legacy_keys(cls, data: Any) -> Any:
        """Earlier versions kept a voice Conversation. Voice Mode no longer uses Conversations, so those keys are dropped and a stored file still loads."""
        if isinstance(data, dict) and LEGACY_STATE_KEYS.intersection(data):
            return {key: value for key, value in data.items() if key not in LEGACY_STATE_KEYS}
        return data


def _atomic_write(path: Path, payload: dict[str, Any]) -> None:
    atomic_write_text(path, json.dumps(payload, indent=2))


def _read_model(path: Path, model_type: type[BaseModel]) -> BaseModel:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return model_type.model_validate(raw)
    except FileNotFoundError:
        return model_type()
    except (OSError, ValueError, ValidationError) as exc:
        logger.warning("Voice file %s is unreadable (%s); using defaults and keeping a .corrupt copy", path.name, exc)
        try:
            os.replace(path, path.with_name(path.name + ".corrupt"))
        except OSError:
            pass
        return model_type()


class VoiceSettingsStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()

    def load(self) -> VoiceSettings:
        with self._lock:
            return _read_model(paths.settings_path(), VoiceSettings)  # type: ignore[return-value]

    def update(self, partial: dict[str, Any]) -> VoiceSettings:
        """Merge a partial update, validate the result, and persist it. Raises ValueError on invalid input."""
        if "version" in partial:
            raise ValueError("version cannot be changed")
        with self._lock:
            current = _read_model(paths.settings_path(), VoiceSettings)
            merged = current.model_dump()
            merged.update(partial)
            try:
                updated = VoiceSettings.model_validate(merged)
            except ValidationError as exc:
                raise ValueError(str(exc)) from exc
            _atomic_write(paths.settings_path(), updated.model_dump())
            return updated


class VoiceStateStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()

    def load(self) -> VoiceState:
        with self._lock:
            return _read_model(paths.state_path(), VoiceState)  # type: ignore[return-value]

    def _mutate(self, change) -> VoiceState:
        with self._lock:
            state = _read_model(paths.state_path(), VoiceState)
            change(state)
            _atomic_write(paths.state_path(), state.model_dump())
            return state  # type: ignore[return-value]

    def forget_ephemeral(self, agent_task_ids: list[str]) -> VoiceState:
        def change(state: VoiceState) -> None:
            for task_id in agent_task_ids:
                state.ephemeral_task_ids.pop(task_id, None)

        return self._mutate(change)

    def add_commitment(self, agent_task_id: str, now: Optional[datetime] = None) -> VoiceState:
        """Remember that Basil told the person it would report back on this task. Old or excess entries are dropped."""
        moment = now or datetime.now(timezone.utc)

        def change(state: VoiceState) -> None:
            state.commitments[agent_task_id] = moment.isoformat()
            fresh: dict[str, str] = {}
            for task_id, stamp in state.commitments.items():
                try:
                    stamped = datetime.fromisoformat(stamp)
                except ValueError:
                    continue
                if stamped.tzinfo is None:
                    stamped = stamped.replace(tzinfo=timezone.utc)
                if (moment - stamped).total_seconds() <= COMMITMENT_MAX_AGE_SECONDS:
                    fresh[task_id] = stamp
            newest = sorted(fresh.items(), key=lambda item: item[1], reverse=True)[:MAX_COMMITMENTS]
            state.commitments = dict(newest)

        return self._mutate(change)

    def save_digest(self, digest: Optional[SessionDigest]) -> VoiceState:
        """Keep the record of the session that just ended, replacing the previous one. None forgets it."""

        def change(state: VoiceState) -> None:
            state.session_digest = digest

        return self._mutate(change)

    def clear_commitments(self, agent_task_ids: list[str]) -> VoiceState:
        def change(state: VoiceState) -> None:
            for task_id in agent_task_ids:
                state.commitments.pop(task_id, None)

        return self._mutate(change)


_settings_store: Optional[VoiceSettingsStore] = None
_state_store: Optional[VoiceStateStore] = None


def get_settings_store() -> VoiceSettingsStore:
    global _settings_store
    if _settings_store is None:
        _settings_store = VoiceSettingsStore()
    return _settings_store


def get_state_store() -> VoiceStateStore:
    global _state_store
    if _state_store is None:
        _state_store = VoiceStateStore()
    return _state_store
