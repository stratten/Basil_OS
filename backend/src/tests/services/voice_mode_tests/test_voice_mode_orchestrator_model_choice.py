"""Which model runs the orchestrator: a local one by default, or the one the person chose for that role, which is also the consent to send it the same context."""

from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest

from .test_voice_mode_continuity import digest_at, human_text, say_turn
from .test_voice_mode_orchestrator_session import scripted  # noqa: F401

SAM = SimpleNamespace(preferred_name="Sam", full_name=None, job_title="Designer", company_name="Acme", custom_instructions=None)


def recent_digest():
    return digest_at(7200, now=datetime.now().astimezone() - timedelta(seconds=7200))


def choose(scripted, model):
    scripted.models.chosen = {"chosen": model}
    return scripted.build(orchestrator_enabled=True, orchestrator_model="chosen")


@pytest.mark.asyncio
async def test_by_default_the_orchestrator_runs_on_the_local_model(scripted):
    session = scripted.build(orchestrator_enabled=True)
    assert await session._orchestrator_model() is scripted.models.local


@pytest.mark.asyncio
async def test_with_a_model_chosen_it_runs_on_that_model(scripted):
    session = choose(scripted, scripted.models.configured)
    assert await session._orchestrator_model() is scripted.models.configured


@pytest.mark.asyncio
async def test_a_chosen_model_that_cannot_be_loaded_falls_back_to_local_never_the_other_way(scripted):
    session = scripted.build(orchestrator_enabled=True, orchestrator_model="chosen")
    assert await session._orchestrator_model() is scripted.models.local
    scripted.models.local = None
    other = scripted.build(orchestrator_enabled=True, orchestrator_model="")
    assert await other._orchestrator_model() is None


@pytest.mark.asyncio
async def test_the_profile_and_last_session_reach_a_local_model(scripted):
    scripted.profile.value = SAM
    scripted.state_store.save_digest(recent_digest())
    scripted.build(orchestrator_enabled=True)
    await say_turn(scripted, "hello there")
    text = human_text(scripted)
    assert "Designer" in text and "ended about 2 hours ago" in text


@pytest.mark.asyncio
async def test_choosing_a_model_is_the_consent_so_the_profile_and_last_session_go_to_it_too(scripted):
    scripted.profile.value = SAM
    scripted.state_store.save_digest(recent_digest())
    session = choose(scripted, scripted.models.configured)
    await say_turn(scripted, "hello there")
    text = human_text(scripted)
    assert "Designer" in text and "Acme" in text and "ended about 2 hours ago" in text
    assert "The user said: \"hello there\"" in text
    assert session._digest_turns == 1


@pytest.mark.asyncio
async def test_the_digest_is_still_written_locally_after_a_turn_on_a_chosen_model(scripted):
    session = choose(scripted, scripted.models.configured)
    await say_turn(scripted, "hello there")
    session._started = True
    session._write_session_digest()
    assert scripted.state_store.load().session_digest is not None
