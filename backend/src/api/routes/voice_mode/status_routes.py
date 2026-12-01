"""Status, settings, voiceprint, shadow log, and preview routes for Voice Mode."""

from __future__ import annotations

import asyncio
import io
import logging
import wave

from fastapi import APIRouter, HTTPException, Query, Response

from api.services.voice_mode.feed_events import publish_status_changed
from api.services.voice_mode.pack_installer import get_pack_installer, pack_is_installed
from api.services.voice_mode.settings_store import get_settings_store
from api.services.voice_mode.shadow_log import get_shadow_log

from .models import CapabilitiesModel, LiveSessionResponse, OpenTaskRequest, PackStatusModel, PreviewRequest, SettingsUpdateRequest, ShadowLogResponse, VoiceStatusResponse

logger = logging.getLogger(__name__)

router = APIRouter()

PREVIEW_SAMPLE_RATE = 24000
PREVIEW_MAX_SENTENCES = 6
_preview_lock = asyncio.Lock()


def _capabilities() -> tuple[CapabilitiesModel, bool]:
    from api.dependencies import get_model_usage_service
    from api.services.voice_mode.asr_adapter import SpeechRecognizer
    from api.services.voice_mode.model_access import local_reasoning_installed
    from api.services.voice_mode.speaker_gate import SpeakerGate

    local_asr, _reason = SpeechRecognizer().availability(local_only=True)
    local_reasoning = local_reasoning_installed(get_model_usage_service())
    enrolled = SpeakerGate().is_enrolled()
    blockers: list[str] = []
    if not pack_is_installed():
        blockers.append("pack_missing")
    if not local_asr:
        blockers.append("asr_unavailable")
    # A listening model the person chose replaces the model on this Mac for the listening check, so ambient listening no longer needs one installed.
    if not local_reasoning and not get_settings_store().load().listening_model:
        blockers.append("local_reasoning_required")
    capabilities = CapabilitiesModel(
        local_asr=local_asr,
        local_reasoning=local_reasoning,
        ambient_allowed=not blockers,
        ambient_blockers=blockers,
    )
    return capabilities, enrolled


@router.get("/status", response_model=VoiceStatusResponse, summary="Get Voice Mode status")
def get_status() -> VoiceStatusResponse:
    from api.services.voice_mode.pack_manifest import ALLOWED_VOICES
    from api.services.voice_mode.services import session_is_active

    capabilities, enrolled = _capabilities()
    return VoiceStatusResponse(
        pack=PackStatusModel(**get_pack_installer().status().as_dict()),
        settings=get_settings_store().load(),
        enrolled=enrolled,
        capabilities=capabilities,
        session_active=session_is_active(),
        voices=list(ALLOWED_VOICES),
    )


@router.get("/live", response_model=LiveSessionResponse, summary="Get what the live Voice Mode session is doing")
async def get_live_session() -> LiveSessionResponse:
    from api.services.voice_mode.services import active_session_panel

    from api.services.voice_mode.feed_events import REVISIONS

    snapshot = await active_session_panel()
    if snapshot is None:
        return LiveSessionResponse(active=False, revision=REVISIONS.current)
    return LiveSessionResponse(active=True, **snapshot)


@router.post("/open-task", summary="Open one of the tasks the live feed shows")
async def open_task(body: OpenTaskRequest):
    """The same on-screen opening the orchestrator's show tool does, so the pane's Open task button and a spoken "show me that task" behave alike. The Mac app validates the id and reports whether it could open the task."""
    from api.services.app_control.native_command_bridge import send_native_command

    outcome = await send_native_command("open_task", {"task_id": body.task_id})
    if not outcome.get("ok"):
        raise HTTPException(status_code=502, detail=str(outcome.get("error") or "The Basil app could not open that task."))
    return {"opened": True}


@router.put("/settings", summary="Update Voice Mode settings")
def update_settings(body: SettingsUpdateRequest):
    partial = body.model_dump(exclude_unset=True)
    if partial.get("entry_mode") == "ambient":
        capabilities, _enrolled = _capabilities()
        if capabilities.ambient_blockers:
            raise HTTPException(status_code=409, detail={"code": "ambient_blocked", "blockers": capabilities.ambient_blockers})
    try:
        updated = get_settings_store().update(partial)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    publish_status_changed()
    return updated


@router.delete("/enrollment", summary="Delete the enrolled voiceprint")
def delete_enrollment():
    from api.services.voice_mode.services import session_is_active
    from api.services.voice_mode.speaker_gate import SpeakerGate

    if session_is_active():
        raise HTTPException(status_code=409, detail={"code": "session_active", "message": "Stop Voice Mode before deleting your voiceprint."})
    SpeakerGate().delete_profile()
    store = get_settings_store()
    if store.load().entry_mode == "ambient":
        store.update({"entry_mode": "wake_word"})
    publish_status_changed()
    return {"enrolled": False}


@router.get("/shadow-log", response_model=ShadowLogResponse, summary="Read the local listening log")
def read_shadow_log(limit: int = Query(default=50)) -> ShadowLogResponse:
    log = get_shadow_log()
    return ShadowLogResponse(count=log.count(), records=log.read(limit))


@router.delete("/shadow-log", summary="Delete the local listening log")
def delete_shadow_log():
    get_shadow_log().clear()
    return {"count": 0}


def _wav_bytes(pcm: bytes) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(PREVIEW_SAMPLE_RATE)
        handle.writeframes(pcm)
    return buffer.getvalue()


@router.post("/preview", summary="Synthesize a short voice preview")
async def preview_voice(body: PreviewRequest) -> Response:
    from api.services.voice_mode.pack_manifest import ALLOWED_VOICES
    from api.services.voice_mode.services import get_voice_services, release_voice_services, session_is_active
    from api.services.voice_mode.speech_text import normalize_for_speech, split_sentences

    if body.voice not in ALLOWED_VOICES:
        raise HTTPException(status_code=422, detail="Unknown voice.")
    if session_is_active():
        raise HTTPException(status_code=409, detail={"code": "session_active", "message": "Previews are unavailable while Voice Mode is running."})
    if not pack_is_installed():
        raise HTTPException(status_code=409, detail={"code": "pack_missing", "message": "The Voice Mode download is not installed."})
    sentences = split_sentences(normalize_for_speech(body.text))[:PREVIEW_MAX_SENTENCES]
    rate = get_settings_store().load().speech_rate
    async with _preview_lock:
        services = get_voice_services()
        try:
            chunks = [await services.tts.synthesize_pcm16(sentence, body.voice, rate) for sentence in sentences]
        finally:
            if not session_is_active():
                await release_voice_services()
    pcm = b"".join(chunks)
    if not pcm:
        raise HTTPException(status_code=422, detail="Nothing speakable in that text.")
    return Response(content=_wav_bytes(pcm), media_type="audio/wav")
