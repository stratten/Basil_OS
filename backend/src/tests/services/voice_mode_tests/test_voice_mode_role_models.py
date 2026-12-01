"""A reasoning model can be chosen for each of the two Voice Mode roles: the listening check and the orchestrator. Automatic is a model on this Mac, a choice that cannot be loaded never moves a role to a provider, and a local model can decide the speech is addressed while a provider model does the work."""

from types import SimpleNamespace

import pytest

from api.routes.voice_mode.models import SettingsUpdateRequest
from api.services.voice_mode import model_access, session as session_module
from api.services.voice_mode.settings_store import VoiceSettings

from .test_voice_mode_orchestrator_session import scripted  # noqa: F401
from .test_voice_mode_session_core import process


# --------------------------------------------------------------------- settings


def test_every_role_is_automatic_by_default_and_can_be_updated():
    settings = VoiceSettings()
    assert (settings.listening_model, settings.orchestrator_model) == ("", "")
    update = SettingsUpdateRequest(listening_model="a", orchestrator_model="c")
    assert update.model_dump(exclude_unset=True) == {"listening_model": "a", "orchestrator_model": "c"}


def test_the_removed_settings_are_no_longer_accepted_by_the_update_request():
    for removed in ({"orchestrator_enabled": True}, {"understanding_model": "b"}):
        with pytest.raises(ValueError):
            SettingsUpdateRequest(**removed)


def test_a_chosen_model_id_is_trimmed_and_bounded():
    assert VoiceSettings(listening_model="  qwen3-8b  ").listening_model == "qwen3-8b"
    with pytest.raises(ValueError):
        VoiceSettings(orchestrator_model="x" * 201)


def test_a_stored_file_from_the_one_switch_version_still_loads(monkeypatch):
    from api.core.models import preferences as preferences_module

    monkeypatch.setattr(preferences_module.Preferences, "load", classmethod(lambda cls: SimpleNamespace(models=SimpleNamespace(reasoning_model="claude-sonnet-5-5"))))
    off = VoiceSettings.model_validate({"orchestrator_enabled": True, "orchestrator_selected_model": False})
    assert off.orchestrator_model == "" and "orchestrator_enabled" not in off.model_dump()
    on = VoiceSettings.model_validate({"orchestrator_enabled": True, "orchestrator_selected_model": True})
    assert on.orchestrator_model == "claude-sonnet-5-5"
    kept = VoiceSettings.model_validate({"orchestrator_selected_model": True, "orchestrator_model": "qwen3-8b"})
    assert kept.orchestrator_model == "qwen3-8b"


def test_the_switch_is_dropped_even_when_preferences_cannot_be_read(monkeypatch):
    from api.core.models import preferences as preferences_module

    def broken(cls):
        raise RuntimeError("unreadable")

    monkeypatch.setattr(preferences_module.Preferences, "load", classmethod(broken))
    assert VoiceSettings.model_validate({"orchestrator_selected_model": True}).orchestrator_model == ""


def test_the_settings_store_keeps_a_stored_one_switch_file_instead_of_discarding_it(harness):
    from api.services.voice_mode import paths

    path = paths.settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('{"version": 1, "voice": "bm_george", "orchestrator_selected_model": false}', encoding="utf-8")
    assert harness.settings.load().voice == "bm_george"
    assert not path.with_name(path.name + ".corrupt").exists()
    assert "orchestrator_selected_model" not in harness.settings.update({"speech_rate": 1.1}).model_dump()
    assert "orchestrator_selected_model" not in path.read_text(encoding="utf-8")


# ---------------------------------------------------------------- role models


@pytest.mark.asyncio
async def test_automatic_roles_use_the_model_on_this_mac(harness):
    session = harness.build()
    assert await session._listening_model() is harness.models.local
    assert await session._orchestrator_model() is harness.models.local


@pytest.mark.asyncio
async def test_each_role_uses_the_model_chosen_for_it(harness):
    listening, orchestrating = object(), object()
    harness.models.chosen = {"small": listening, "large": orchestrating}
    session = harness.build(listening_model="small", orchestrator_model="large")
    assert await session._listening_model() is listening
    assert await session._orchestrator_model() is orchestrating


@pytest.mark.asyncio
async def test_a_listening_choice_that_cannot_load_falls_back_to_the_local_model_never_a_provider(harness):
    session = harness.build(listening_model="gone", orchestrator_model="gone")
    assert await session._listening_model() is harness.models.local
    assert await session._orchestrator_model() is harness.models.local


@pytest.mark.asyncio
async def test_without_any_local_model_a_failed_choice_leaves_the_orchestrator_with_no_model(harness):
    harness.models.local = None
    session = harness.build(orchestrator_model="gone")
    assert await session._orchestrator_model() is None


@pytest.mark.asyncio
async def test_a_chosen_model_is_loaded_once_and_the_choice_can_change_between_utterances(harness):
    first, second = object(), object()
    harness.models.chosen = {"one": first, "two": second}
    session = harness.build(listening_model="one")
    assert await session._listening_model() is first
    harness.settings.update({"listening_model": "two"})
    assert await session._listening_model() is second
    harness.settings.update({"listening_model": ""})
    assert await session._listening_model() is harness.models.local


# ------------------------------------------------------------ the listening check feeds the orchestrator


@pytest.mark.asyncio
async def test_the_listening_model_only_decides_addressed_and_the_orchestrator_gets_the_words_unchanged(harness):
    chosen = object()
    harness.models.chosen = {"small": chosen}
    harness.build(entry_mode="ambient", listening_model="small")
    harness.gate.enrolled = False
    await process(harness, "what did I do yesterday")
    assert len(harness.classifier.calls) == 1 and harness.classifier.calls[0].model is chosen
    assert harness.turns == ["what did I do yesterday"]


@pytest.mark.asyncio
async def test_the_orchestrator_is_never_given_speech_the_listening_model_says_is_not_for_basil(harness):
    harness.build(entry_mode="ambient")
    harness.gate.enrolled = False
    harness.classifier.verdicts = [False]
    await process(harness, "so anyway I told him it was fine")
    assert len(harness.classifier.calls) == 1 and harness.turns == []


@pytest.mark.asyncio
async def test_a_local_model_can_listen_while_a_provider_model_runs_the_orchestrator(scripted):  # noqa: F811
    provider = scripted.models.configured
    scripted.models.chosen = {"provider": provider}
    session = scripted.build(entry_mode="ambient", orchestrator_model="provider", listening_model="")
    assert await session._listening_model() is scripted.models.local
    assert await session._orchestrator_model() is provider
    assert provider is not scripted.models.local


# -------------------------------------------------------------- preconditions


def test_ambient_listening_needs_no_installed_local_model_when_a_listening_model_is_chosen(harness, monkeypatch):
    monkeypatch.setattr(session_module, "local_reasoning_installed", lambda usage: False)
    assert harness.build(entry_mode="ambient")._preflight()[0] == "local_reasoning_required"
    assert harness.build(entry_mode="ambient", listening_model="claude-sonnet-5-5")._preflight()[0] == "orchestrator_model_required"
    assert harness.build(entry_mode="ambient", listening_model="claude-sonnet-5-5", orchestrator_model="claude-sonnet-5-5")._preflight() is None


@pytest.mark.asyncio
async def test_warm_up_loads_the_orchestrator_model(harness):
    big = object()
    harness.models.chosen = {"big": big}
    session = harness.build(orchestrator_model="big")
    await session._warm_up_model()
    assert session._model_cache["selected:big"][1] is big


# ------------------------------------------------------------- model_access


class FakeModelService:
    def __init__(self, loaded=None, error=None):
        self.loaded, self.error, self.requests = loaded, error, []

    async def load_model_by_id(self, model_id, capabilities):
        self.requests.append(model_id)
        if self.error is not None:
            raise self.error
        return self.loaded

    async def load_custom_model(self, model_id, capabilities):
        self.requests.append(("custom", model_id))
        return self.loaded


@pytest.mark.asyncio
async def test_a_chosen_model_is_loaded_exactly_and_never_replaced_by_another(monkeypatch):
    model = object()
    service = SimpleNamespace(model_service=FakeModelService(loaded=model))
    assert await model_access.resolve_selected_model(service, " qwen3-8b ") is model
    assert service.model_service.requests == ["qwen3-8b"]
    assert await model_access.resolve_selected_model(service, "  ") is None
    broken = SimpleNamespace(model_service=FakeModelService(error=RuntimeError("not installed")))
    assert await model_access.resolve_selected_model(broken, "qwen3-8b") is None


@pytest.mark.asyncio
async def test_a_custom_model_is_loaded_through_the_custom_loader(monkeypatch):
    from api.core.models import models_registry

    monkeypatch.setattr(models_registry, "get_custom_models", lambda: {"mine": {}})
    service = SimpleNamespace(model_service=FakeModelService(loaded="custom-model"))
    assert await model_access.resolve_selected_model(service, "mine") == "custom-model"
    assert service.model_service.requests == [("custom", "mine")]
