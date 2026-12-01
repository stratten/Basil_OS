import io
import wave
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from api.routes.voice_mode import router
from api.routes.voice_mode import pack_routes, status_routes
from api.services.voice_mode import services as voice_services
from api.services.voice_mode.pack_installer import PackStatus
from api.services.voice_mode.settings_store import get_settings_store
from api.services.voice_mode.shadow_log import get_shadow_log


class FakeInstaller:
    def __init__(self):
        self.state = PackStatus("absent", 0.0, 0, 100, None)
        self.uninstall_error = None
        self.uninstalled = 0
        self.start_calls = 0

    def status(self):
        return self.state

    def start(self):
        self.start_calls += 1
        if self.state.state != "installing":
            self.state = PackStatus("installing", 0.0, 0, 100, None)
        return self.state

    def uninstall(self):
        if self.uninstall_error is not None:
            raise self.uninstall_error
        self.uninstalled += 1
        self.state = PackStatus("absent", 0.0, 0, 100, None)


@pytest.fixture
def installer(monkeypatch):
    fake = FakeInstaller()
    monkeypatch.setattr(pack_routes, "get_pack_installer", lambda: fake)
    monkeypatch.setattr(status_routes, "get_pack_installer", lambda: fake)
    return fake


@pytest.fixture
def blockers(monkeypatch):
    """Capabilities are replaced by a controllable value; one test below exercises the real function with fakes."""
    holder = SimpleNamespace(value=[], enrolled=False)

    def capabilities():
        model = status_routes.CapabilitiesModel(local_asr=True, local_reasoning=True, ambient_allowed=not holder.value, ambient_blockers=list(holder.value))
        return model, holder.enrolled

    monkeypatch.setattr(status_routes, "_capabilities", capabilities)
    return holder


@pytest.fixture
def client(voice_roots, installer, blockers, monkeypatch):
    monkeypatch.setattr(voice_services, "_active_session", None)
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as test_client:
        yield test_client
    monkeypatch.setattr(voice_services, "_active_session", None)


def test_status_reports_pack_settings_capabilities_session_and_voices(client, blockers):
    blockers.value = ["enrollment_required"]
    body = client.get("/voice-mode/status").json()
    assert body["pack"] == {"state": "absent", "progress": 0.0, "bytes_done": 0, "bytes_total": 100, "error": None}
    assert body["settings"]["entry_mode"] == "wake_word" and body["settings"]["enabled"] is False
    assert body["capabilities"]["ambient_blockers"] == ["enrollment_required"] and body["capabilities"]["ambient_allowed"] is False
    assert body["session_active"] is False and body["enrolled"] is False
    assert "af_heart" in body["voices"] and len(body["voices"]) == 8


def test_capabilities_name_every_missing_prerequisite(monkeypatch, voice_roots):
    import api.dependencies as dependencies
    from api.services.voice_mode import asr_adapter, model_access, speaker_gate

    state = SimpleNamespace(asr=False, reasoning=False, enrolled=False, pack=False)
    monkeypatch.setattr(dependencies, "get_model_usage_service", lambda: object())
    monkeypatch.setattr(asr_adapter, "SpeechRecognizer", lambda: SimpleNamespace(availability=lambda local_only=False: (state.asr, None)))
    monkeypatch.setattr(model_access, "local_reasoning_installed", lambda usage: state.reasoning)
    monkeypatch.setattr(speaker_gate, "SpeakerGate", lambda: SimpleNamespace(is_enrolled=lambda: state.enrolled))
    monkeypatch.setattr(status_routes, "pack_is_installed", lambda: state.pack)
    capabilities, enrolled = status_routes._capabilities()
    assert capabilities.ambient_blockers == ["pack_missing", "asr_unavailable", "local_reasoning_required"] and not enrolled
    state.pack = state.asr = state.reasoning = True
    capabilities, enrolled = status_routes._capabilities()
    assert capabilities.ambient_blockers == [] and capabilities.ambient_allowed is True and enrolled is False, "a missing voiceprint is a warning in the panel, never a blocker"
    state.enrolled = True
    capabilities, enrolled = status_routes._capabilities()
    assert capabilities.ambient_blockers == [] and capabilities.ambient_allowed is True and enrolled is True


def test_a_listening_model_that_the_person_chose_lifts_the_local_reasoning_blocker(monkeypatch, voice_roots):
    import api.dependencies as dependencies
    from api.services.voice_mode import asr_adapter, model_access, speaker_gate

    monkeypatch.setattr(dependencies, "get_model_usage_service", lambda: object())
    monkeypatch.setattr(asr_adapter, "SpeechRecognizer", lambda: SimpleNamespace(availability=lambda local_only=False: (True, None)))
    monkeypatch.setattr(model_access, "local_reasoning_installed", lambda usage: False)
    monkeypatch.setattr(speaker_gate, "SpeakerGate", lambda: SimpleNamespace(is_enrolled=lambda: False))
    monkeypatch.setattr(status_routes, "pack_is_installed", lambda: True)
    assert status_routes._capabilities()[0].ambient_blockers == ["local_reasoning_required"]
    get_settings_store().update({"listening_model": "claude-sonnet-5-5"})
    capabilities, _enrolled = status_routes._capabilities()
    assert capabilities.ambient_blockers == [] and capabilities.ambient_allowed is True and capabilities.local_reasoning is False


def test_each_role_model_can_be_chosen_cleared_and_validated(client):
    response = client.put("/voice-mode/settings", json={"listening_model": "qwen3-8b", "orchestrator_model": "  gpt-5  "})
    assert response.status_code == 200
    stored = get_settings_store().load()
    assert (stored.listening_model, stored.orchestrator_model) == ("qwen3-8b", "gpt-5")
    assert client.put("/voice-mode/settings", json={"listening_model": ""}).json()["listening_model"] == ""
    assert get_settings_store().load().orchestrator_model == "gpt-5"
    assert client.put("/voice-mode/settings", json={"orchestrator_model": "x" * 201}).status_code == 422
    for removed in ({"orchestrator_selected_model": True}, {"orchestrator_enabled": True}, {"understanding_model": "x"}):
        assert client.put("/voice-mode/settings", json=removed).status_code == 422


def test_settings_updates_validate_and_persist(client):
    response = client.put("/voice-mode/settings", json={"voice": "bm_george", "speech_rate": 1.2, "engagement_window_seconds": 30})
    assert response.status_code == 200 and response.json()["voice"] == "bm_george"
    assert get_settings_store().load().speech_rate == 1.2
    assert client.put("/voice-mode/settings", json={"voice": "nobody"}).status_code == 422
    assert client.put("/voice-mode/settings", json={"speech_rate": 5}).status_code == 422
    assert client.put("/voice-mode/settings", json={"unknown_field": 1}).status_code == 422
    assert client.put("/voice-mode/settings", json={"speaker_accept_threshold": 0.2, "speaker_reject_threshold": 0.4}).status_code == 422
    assert get_settings_store().load().voice == "bm_george"


def test_ambient_mode_is_refused_until_every_prerequisite_is_met(client, blockers):
    blockers.value = ["pack_missing", "enrollment_required"]
    response = client.put("/voice-mode/settings", json={"entry_mode": "ambient"})
    assert response.status_code == 409 and response.json()["detail"] == {"code": "ambient_blocked", "blockers": ["pack_missing", "enrollment_required"]}
    assert get_settings_store().load().entry_mode == "wake_word"
    blockers.value = []
    assert client.put("/voice-mode/settings", json={"entry_mode": "ambient"}).json()["entry_mode"] == "ambient"
    blockers.value = ["pack_missing"]
    assert client.put("/voice-mode/settings", json={"entry_mode": "wake_word"}).status_code == 200


def test_deleting_the_voiceprint_resets_ambient_mode_and_is_refused_during_a_session(client, monkeypatch):
    from api.services.voice_mode import speaker_gate

    deleted = []
    monkeypatch.setattr(speaker_gate, "SpeakerGate", lambda: SimpleNamespace(delete_profile=lambda: deleted.append(1)))
    get_settings_store().update({"entry_mode": "ambient"})
    voice_services.claim_session(object())
    refused = client.delete("/voice-mode/enrollment")
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "session_active" and deleted == []
    voice_services._active_session = None
    assert client.delete("/voice-mode/enrollment").json() == {"enrolled": False}
    assert deleted == [1] and get_settings_store().load().entry_mode == "wake_word"


def test_shadow_log_can_be_read_with_a_bounded_limit_and_cleared(client):
    log = get_shadow_log()
    for index in range(5):
        log.append({"text": f"line {index}", "action": "converse"})
    body = client.get("/voice-mode/shadow-log", params={"limit": 2}).json()
    assert body["count"] == 5 and [record["text"] for record in body["records"]] == ["line 4", "line 3"]
    assert len(client.get("/voice-mode/shadow-log", params={"limit": 0}).json()["records"]) == 1
    assert len(client.get("/voice-mode/shadow-log", params={"limit": 9999}).json()["records"]) == 5
    assert client.delete("/voice-mode/shadow-log").json() == {"count": 0}
    assert client.get("/voice-mode/shadow-log").json() == {"count": 0, "records": []}


def test_pack_install_returns_202_when_it_starts_and_200_when_already_running(client, installer):
    first = client.post("/voice-mode/pack/install")
    assert first.status_code == 202 and first.json()["state"] == "installing"
    second = client.post("/voice-mode/pack/install")
    assert second.status_code == 200 and second.json()["state"] == "installing"
    installer.state = PackStatus("installed", 1.0, 100, 100, None)
    installer.start = lambda: installer.state
    assert client.post("/voice-mode/pack/install").status_code == 200


def test_pack_removal_turns_voice_mode_off_and_is_refused_during_a_session_or_install(client, installer):
    get_settings_store().update({"enabled": True})
    voice_services.claim_session(object())
    assert client.delete("/voice-mode/pack").json()["detail"]["code"] == "session_active"
    voice_services._active_session = None
    installer.uninstall_error = RuntimeError("busy")
    busy = client.delete("/voice-mode/pack")
    assert busy.status_code == 409 and busy.json()["detail"]["code"] == "install_in_progress" and get_settings_store().load().enabled is True
    installer.uninstall_error = None
    removed = client.delete("/voice-mode/pack")
    assert removed.status_code == 200 and removed.json()["state"] == "absent" and installer.uninstalled == 1
    assert get_settings_store().load().enabled is False


class PreviewServices:
    def __init__(self):
        self.calls = []
        self.tts = SimpleNamespace(synthesize_pcm16=self.synthesize)

    async def synthesize(self, sentence, voice, rate):
        self.calls.append((sentence, voice, rate))
        return b"\x01\x00" * 2400


@pytest.fixture
def preview(monkeypatch):
    services = PreviewServices()
    released = []

    async def release():
        released.append(1)

    monkeypatch.setattr(status_routes, "pack_is_installed", lambda: True)
    monkeypatch.setattr(voice_services, "get_voice_services", lambda: services)
    monkeypatch.setattr(voice_services, "release_voice_services", release)
    return SimpleNamespace(services=services, released=released)


def test_preview_returns_a_wav_and_releases_the_model_when_no_session_runs(client, preview):
    response = client.post("/voice-mode/preview", json={"voice": "af_bella", "text": "First sentence. Second sentence."})
    assert response.status_code == 200 and response.headers["content-type"] == "audio/wav"
    with wave.open(io.BytesIO(response.content), "rb") as handle:
        assert (handle.getnchannels(), handle.getsampwidth(), handle.getframerate(), handle.getnframes()) == (1, 2, 24000, 4800)
    assert [call[:2] for call in preview.services.calls] == [("First sentence.", "af_bella"), ("Second sentence.", "af_bella")]
    assert preview.released == [1]


def test_preview_limits_sentences_and_validates_its_inputs(client, preview, monkeypatch):
    text = " ".join(f"Sentence {number} here." for number in range(10))
    assert client.post("/voice-mode/preview", json={"voice": "af_heart", "text": text}).status_code == 200
    assert len(preview.services.calls) == status_routes.PREVIEW_MAX_SENTENCES
    assert client.post("/voice-mode/preview", json={"voice": "nobody", "text": "Hi."}).status_code == 422
    assert client.post("/voice-mode/preview", json={"voice": "af_heart", "text": ""}).status_code == 422
    assert client.post("/voice-mode/preview", json={"voice": "af_heart", "text": "x" * 301}).status_code == 422
    assert client.post("/voice-mode/preview", json={"voice": "af_heart", "text": "   "}).status_code == 422
    calls = len(preview.services.calls)
    monkeypatch.setattr(status_routes, "pack_is_installed", lambda: False)
    missing = client.post("/voice-mode/preview", json={"voice": "af_heart", "text": "Hello there."})
    assert missing.status_code == 409 and missing.json()["detail"]["code"] == "pack_missing" and len(preview.services.calls) == calls


def test_preview_is_refused_while_a_session_runs_and_never_unloads_a_running_session(client, preview):
    voice_services.claim_session(object())
    refused = client.post("/voice-mode/preview", json={"voice": "af_heart", "text": "Hello there."})
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "session_active" and preview.services.calls == []
    assert preview.released == []


def test_the_socket_rejects_a_bad_request_and_a_second_session(client):
    for query in ("", "?client=web", "?client=native&mode=other"):
        with client.websocket_connect("/voice-mode/ws" + query) as socket:
            with pytest.raises(WebSocketDisconnect) as closed:
                socket.receive_text()
        assert closed.value.code == 4400
    voice_services.claim_session(object())
    with client.websocket_connect("/voice-mode/ws?client=native") as socket:
        with pytest.raises(WebSocketDisconnect) as closed:
            socket.receive_text()
    assert closed.value.code == 4409
    assert voice_services.session_is_active() is True


@pytest.fixture
def session_wiring(monkeypatch):
    import api.dependencies as dependencies
    from api.services.voice_mode import ephemeral_tasks, session as session_module

    record = SimpleNamespace(runs=[], sweeps=[], created=[], released=[], sweep_error=None, create_error=None, active_during_run=None)

    class FakeSession:
        def __init__(self, websocket, **kwargs):
            if record.create_error is not None:
                raise record.create_error
            record.created.append(kwargs)

        async def run(self):
            record.active_during_run = voice_services.session_is_active()
            record.runs.append(1)

    async def sweep(state_store, knowledge):
        record.sweeps.append(knowledge)
        if record.sweep_error is not None:
            raise record.sweep_error
        return 0

    async def release():
        record.released.append(1)

    knowledge = object()
    monkeypatch.setattr(dependencies, "get_knowledge_service", lambda: knowledge)
    monkeypatch.setattr(dependencies, "get_model_usage_service", lambda: "usage")
    monkeypatch.setattr(session_module, "VoiceSession", FakeSession)
    monkeypatch.setattr(ephemeral_tasks, "sweep_ephemeral_tasks", sweep)
    monkeypatch.setattr(voice_services, "get_voice_services", lambda: "services")
    monkeypatch.setattr(voice_services, "release_voice_services", release)
    record.knowledge = knowledge
    return record


def test_a_session_socket_claims_the_slot_sweeps_old_tasks_and_releases_the_slot(client, session_wiring):
    with client.websocket_connect("/voice-mode/ws?client=native") as socket:
        pass
    assert session_wiring.runs == [1] and session_wiring.active_during_run is True and voice_services.session_is_active() is False
    kwargs = session_wiring.created[0]
    assert kwargs["mode"] == "session" and kwargs["services"] == "services" and kwargs["model_usage_service"] == "usage"
    assert kwargs["knowledge_service"] is session_wiring.knowledge and kwargs["wake_word_service"] is None
    assert session_wiring.sweeps == [session_wiring.knowledge]


def test_an_enrollment_socket_skips_the_sweep_and_a_failed_sweep_does_not_stop_a_session(client, session_wiring):
    with client.websocket_connect("/voice-mode/ws?client=native&mode=enrollment"):
        pass
    assert session_wiring.created[0]["mode"] == "enrollment" and session_wiring.sweeps == []
    session_wiring.sweep_error = RuntimeError("database locked")
    with client.websocket_connect("/voice-mode/ws?client=native"):
        pass
    assert session_wiring.runs == [1, 1] and voice_services.session_is_active() is False


def test_a_session_that_cannot_be_created_closes_with_4500_and_frees_everything(client, session_wiring):
    session_wiring.create_error = RuntimeError("no memory")
    with client.websocket_connect("/voice-mode/ws?client=native") as socket:
        with pytest.raises(WebSocketDisconnect) as closed:
            socket.receive_text()
    assert closed.value.code == 4500 and session_wiring.released == [1] and voice_services.session_is_active() is False


def test_open_task_asks_the_mac_app_to_open_that_task_and_reports_when_it_could_not(client, monkeypatch):
    from api.services.app_control import native_command_bridge

    sent = []

    async def fake_send(verb, params=None, timeout=5.0):
        sent.append((verb, dict(params or {})))
        return {"ok": True}

    monkeypatch.setattr(native_command_bridge, "send_native_command", fake_send)
    response = client.post("/voice-mode/open-task", json={"task_id": "task-7"})
    assert response.status_code == 200 and response.json() == {"opened": True}
    assert sent == [("open_task", {"task_id": "task-7"})]

    async def refused(verb, params=None, timeout=5.0):
        return {"ok": False, "error": "The Basil app is not connected, so it could not be asked to do that."}

    monkeypatch.setattr(native_command_bridge, "send_native_command", refused)
    failed = client.post("/voice-mode/open-task", json={"task_id": "task-7"})
    assert failed.status_code == 502 and "not connected" in failed.json()["detail"]


def test_open_task_rejects_a_missing_empty_or_extra_field_before_anything_is_sent(client, monkeypatch):
    from api.services.app_control import native_command_bridge

    async def never(verb, params=None, timeout=5.0):
        raise AssertionError("nothing should be sent for an invalid request")

    monkeypatch.setattr(native_command_bridge, "send_native_command", never)
    assert client.post("/voice-mode/open-task", json={}).status_code == 422
    assert client.post("/voice-mode/open-task", json={"task_id": ""}).status_code == 422
    assert client.post("/voice-mode/open-task", json={"task_id": "t", "path": "/etc"}).status_code == 422
