"""Regression tests: calls that block must not run on the event-loop thread, or the whole backend (websocket, agents, health) freezes while they wait."""

from __future__ import annotations

import subprocess
import threading

import pytest

from api.routes.meetings.post_processing_routes import complete_windowed_retranscription
from api.services.meetings import meeting_search_indexer
from api.services.meetings.meeting_recorder import MeetingMetadata, MeetingRecorder


@pytest.mark.asyncio
async def test_meeting_completion_reindexes_off_the_event_loop(tmp_path, monkeypatch):
    loop_thread = threading.get_ident()
    seen: dict[str, int] = {}
    metadata = MeetingMetadata(id="meeting-1", name="Test", start_time="2026-07-10T09:00:00Z", end_time="2026-07-10T10:00:00Z")
    monkeypatch.setattr(MeetingRecorder, "get_meeting_directory", staticmethod(lambda _id: tmp_path))
    monkeypatch.setattr(MeetingRecorder, "load_metadata", staticmethod(lambda _id: metadata))
    monkeypatch.setattr("api.routes.meetings.post_processing_routes.finalize_recorded_window_upgrades", lambda _id: seen.setdefault("finalize", threading.get_ident()))
    monkeypatch.setattr(meeting_search_indexer, "reindex", lambda _id: seen.setdefault("reindex", threading.get_ident()))

    result = await complete_windowed_retranscription("meeting-1")

    assert result == {"meeting_id": "meeting-1", "status": "complete"}
    assert seen["finalize"] != loop_thread
    assert seen["reindex"] != loop_thread


@pytest.mark.asyncio
async def test_email_client_availability_probe_runs_off_the_event_loop(monkeypatch):
    from api.services.agent_processing.tools.direct_application_interactions.email_integration import email_client_service as module

    loop_thread = threading.get_ident()
    seen: list[int] = []

    def fake_run(command, **kwargs):
        seen.append(threading.get_ident())
        return subprocess.CompletedProcess(command, 0, stdout="/Applications/Mail.app\n", stderr="")

    monkeypatch.setattr(module.safe_spawn, "run", fake_run)
    service = module.EmailClientService()
    client = module.EmailClient(name="Mail", bundle_id="com.apple.mail", is_running=False, automation_method="applescript", capabilities=[], priority=1)

    assert await service._verify_client_availability(client) is True
    assert seen and seen[0] != loop_thread


@pytest.mark.asyncio
async def test_email_client_availability_probe_reports_false_when_nothing_found(monkeypatch):
    from api.services.agent_processing.tools.direct_application_interactions.email_integration import email_client_service as module

    monkeypatch.setattr(module.safe_spawn, "run", lambda command, **kwargs: subprocess.CompletedProcess(command, 0, stdout="", stderr=""))
    client = module.EmailClient(name="Mail", bundle_id="com.apple.mail", is_running=False, automation_method="applescript", capabilities=[], priority=1)

    assert await module.EmailClientService()._verify_client_availability(client) is False


@pytest.mark.asyncio
async def test_local_model_load_plans_the_native_load_off_the_event_loop(monkeypatch, tmp_path):
    pytest.importorskip("llama_cpp")
    from types import SimpleNamespace

    from api.core.models.base_model import ModelState
    from api.core.models.reasoning import llama_cpp_model
    from api.core.models.reasoning.llama_cpp_model import LlamaCppModel

    loop_thread = threading.get_ident()
    seen: dict[str, int] = {}
    model_path = tmp_path / "planned.gguf"
    monkeypatch.setattr(llama_cpp_model, "_MODEL_CACHE", {})

    class FakeLlm:
        chat_format = "chatml"

        def n_ctx(self):
            return 4096

    def plan_native_load():
        seen["plan"] = threading.get_ident()
        return SimpleNamespace(n_ctx=4096)

    def open_native_context(cache_key, load_plan):
        seen["open"] = threading.get_ident()
        return FakeLlm()

    model = LlamaCppModel.__new__(LlamaCppModel)
    model.state = ModelState.UNLOADED
    model.model_path = model_path
    model._plan_native_load = plan_native_load
    model._open_native_context = open_native_context
    monkeypatch.setattr(llama_cpp_model, "_register_wrapper", lambda *args, **kwargs: None)

    await model.load()

    assert model.state == ModelState.READY
    assert seen["plan"] != loop_thread
    assert seen["open"] != loop_thread
