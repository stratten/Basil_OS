import asyncio
from types import SimpleNamespace

import pytest

from .support import (
    FakeClassifier,
    FakeClock,
    FakeGate,
    FakeKnowledge,
    FakeRecapGenerator,
    FakeRecognizer,
    FakeSegmenter,
    FakeTTS,
    FakeWakeListener,
    FakeWakeService,
    FakeWebSocket,
)


@pytest.fixture
def voice_roots(tmp_path, monkeypatch):
    """Point every Voice Mode path at a private temporary directory and reset module-level singletons."""
    from api.services.voice_mode import paths, settings_store, shadow_log

    data_dir = tmp_path / "data" / "voice_mode"
    pack_dir = tmp_path / "models" / "voice"
    monkeypatch.setattr(paths, "voice_data_dir", lambda create=False: _ensure(data_dir, create))
    monkeypatch.setattr(paths, "voice_pack_dir", lambda create=False: _ensure(pack_dir, create))
    monkeypatch.setattr(settings_store, "_settings_store", None)
    monkeypatch.setattr(settings_store, "_state_store", None)
    monkeypatch.setattr(shadow_log, "_shadow_log", None)
    return {"data": data_dir, "pack": pack_dir}


def _ensure(path, create):
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


@pytest.fixture
def harness(monkeypatch, voice_roots, stored_results_stub):
    """Build sessions around scripted fakes. Call harness.build(mode=...) once per test."""
    import api.dependencies as dependencies
    from api.services.voice_mode import pack_installer, session, session_actions, session_continuity
    from api.services.voice_mode.services import VoiceServices
    from api.services.voice_mode.settings_store import get_settings_store, get_state_store
    from api.services.voice_mode.shadow_log import ShadowLog

    models = SimpleNamespace(configured=object(), local=object(), chosen={})

    async def configured(usage):
        return models.configured

    async def local(usage):
        return models.local

    async def chosen(usage, model_id):
        return models.chosen.get(model_id)

    monkeypatch.setattr(session_actions, "resolve_configured_model", configured)
    monkeypatch.setattr(session_actions, "resolve_local_model", local)
    monkeypatch.setattr(session_actions, "resolve_selected_model", chosen)
    profile = SimpleNamespace(value=None)

    async def load_profile():
        return profile.value

    monkeypatch.setattr(session_continuity, "load_user_profile", load_profile)
    monkeypatch.setattr(session, "pack_is_installed", lambda: True)
    monkeypatch.setattr(session, "local_reasoning_installed", lambda usage: True)
    monkeypatch.setattr(session, "SpeechSegmenter", FakeSegmenter)
    monkeypatch.setattr(session, "WakeListener", FakeWakeListener)

    async def no_release():
        return None

    monkeypatch.setattr(session, "release_voice_services", no_release)

    submission = SimpleNamespace(canceled=[], clarifications=[], clarification_result=None, cancel_error=None)

    class Submission:
        async def cancel_agent_task_durably(self, task_id, reason):
            if submission.cancel_error is not None:
                raise submission.cancel_error
            submission.canceled.append((task_id, reason))

        async def add_clarification(self, *, agent_task_id, clarification_text):
            submission.clarifications.append((agent_task_id, clarification_text))
            return submission.clarification_result

    monkeypatch.setattr(dependencies, "get_agent_task_submission_service", lambda websocket=None: Submission())

    turns = []

    state = SimpleNamespace(
        profile=profile, models=models, turns=turns, submission=submission,
        clock=FakeClock(), websocket=FakeWebSocket(), knowledge=FakeKnowledge(), wake_service=FakeWakeService(),
        tts=FakeTTS(), recognizer=FakeRecognizer(), gate=FakeGate(), classifier=FakeClassifier(), recap=FakeRecapGenerator(),
        settings=get_settings_store(), state_store=get_state_store(), shadow=ShadowLog(), session=None,
    )

    def build(mode="session", **settings):
        for removed in ("orchestrator_enabled", "understanding_model"):
            settings.pop(removed, None)
        if settings:
            state.settings.update(settings)
        services = VoiceServices(tts=state.tts, recognizer=state.recognizer, gate=state.gate, classifier=state.classifier, recap_generator=state.recap)
        state.session = session.VoiceSession(
            state.websocket, mode=mode, services=services, settings_store=state.settings, state_store=state.state_store,
            shadow_log=state.shadow, knowledge_service=state.knowledge, model_usage_service=object(),
            wake_word_service=state.wake_service, clock=state.clock,
        )
        return state.session

    def queued_text():
        return [item.text for item in state.session._queue._items]

    async def settle(rounds=5):
        for _ in range(rounds):
            await asyncio.sleep(0)
        pending = list(state.session._background)
        if pending:
            await asyncio.wait(pending, timeout=2.0)
        for _ in range(rounds):
            await asyncio.sleep(0)

    def capture_turns():
        """Replace the orchestrator turn with a recorder, so routing tests see what reached it without running a model."""
        async def record(text, model):
            turns.append(text)

        state.session._run_orchestrator = record

    state.build = build
    state.capture_turns = capture_turns
    state.queued_text = queued_text
    state.settle = settle
    state.pack_installer = pack_installer
    return state


@pytest.fixture
def stored_results_stub(monkeypatch):
    import api.routes.agent_tasks.utils as utils

    monkeypatch.setattr(utils, "extract_result_data", lambda task: (task.result, [], [], None, []))
