"""Tests for AgentTask audio model-selection routing."""

from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from starlette.datastructures import Headers, UploadFile

from api.routes.agent_tasks import audio_routes


@pytest.mark.asyncio
async def test_process_audio_forwards_selected_reasoning_model(monkeypatch: pytest.MonkeyPatch) -> None:
    transcription_service = SimpleNamespace(transcribe=AsyncMock(return_value="Draft the launch summary"))
    monkeypatch.setattr(audio_routes, "resolve_transcription_service", lambda: transcription_service)

    service = SimpleNamespace(
        get_current_screenshot_data=lambda: None,
        process_agent_task_direct=AsyncMock(return_value={"success": True}),
    )
    audio_file = UploadFile(
        file=BytesIO(b"\x00" * 64),
        filename="agent-task.wav",
        headers=Headers({"content-type": "audio/wav"}),
    )

    response = await audio_routes.process_agent_task_audio(
        audio_file=audio_file,
        agent_task_id=None,
        root_task_id=None,
        previous_task_id=None,
        reference_paths=None,
        model_id="reasoning-model-123",
        service=service,
    )

    assert response.success is True
    service.process_agent_task_direct.assert_awaited_once_with(
        agent_task="Draft the launch summary",
        clarification_agent_task=None,
        agent_task_id=None,
        root_task_id=None,
        previous_task_id=None,
        reference_paths=None,
        model_id="reasoning-model-123",
    )


async def _fail_transcription(monkeypatch: pytest.MonkeyPatch, plain_message: str) -> HTTPException:
    transcription_service = SimpleNamespace(transcribe=AsyncMock(side_effect=FileNotFoundError("Parakeet bundle directory not found: /tmp/x")))
    monkeypatch.setattr(audio_routes, "resolve_transcription_service", lambda: transcription_service)
    monkeypatch.setattr(audio_routes, "unavailable_transcription_message", lambda: plain_message)
    service = SimpleNamespace(get_current_screenshot_data=lambda: None, process_agent_task_direct=AsyncMock())
    audio_file = UploadFile(
        file=BytesIO(b"\x00" * 64),
        filename="agent-task.wav",
        headers=Headers({"content-type": "audio/wav"}),
    )
    with pytest.raises(HTTPException) as raised:
        await audio_routes.process_agent_task_audio(
            audio_file=audio_file,
            agent_task_id=None,
            root_task_id=None,
            previous_task_id=None,
            reference_paths=None,
            model_id=None,
            service=service,
        )
    service.process_agent_task_direct.assert_not_awaited()
    return raised.value


@pytest.mark.asyncio
async def test_a_missing_transcription_model_fails_with_a_plain_message(monkeypatch: pytest.MonkeyPatch) -> None:
    message = "The transcription model chosen in Settings, Whisper Tiny (English), is not installed on this Mac."
    error = await _fail_transcription(monkeypatch, message)
    assert error.status_code == 500
    assert error.detail == message


@pytest.mark.asyncio
async def test_a_transcription_failure_with_the_model_installed_keeps_the_raw_error(monkeypatch: pytest.MonkeyPatch) -> None:
    error = await _fail_transcription(monkeypatch, "")
    assert error.status_code == 500
    assert error.detail.startswith("Error processing agent-task audio:")
    assert "Parakeet bundle directory not found" in error.detail
