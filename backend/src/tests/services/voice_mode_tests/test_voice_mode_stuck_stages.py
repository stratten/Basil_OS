import asyncio

import pytest
from langchain_core.messages import HumanMessage

from api.services.voice_mode import session as session_module, session_actions, session_orchestrator
from api.services.voice_mode.session_support import bounded

from .test_voice_mode_orchestrator_runtime import call
from .test_voice_mode_orchestrator_session import scripted  # noqa: F401
from .test_voice_mode_session_core import log, process


@pytest.mark.asyncio
async def test_bounded_returns_the_value_of_a_call_that_finishes_in_time():
    async def quick():
        return 7

    assert await bounded(quick(), 1.0, "a quick call") == (True, 7)


@pytest.mark.asyncio
async def test_bounded_abandons_a_call_with_slow_cancellation_cleanup_without_waiting_for_it():
    async def slow_to_clean_up():
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            await asyncio.sleep(0.6)
            raise

    started = asyncio.get_running_loop().time()
    assert await bounded(slow_to_clean_up(), 0.1, "a slow call") == (False, None)
    assert asyncio.get_running_loop().time() - started < 0.4
    await asyncio.sleep(0.8)


@pytest.mark.asyncio
async def test_bounded_lets_the_calls_own_exception_through():
    async def failing():
        raise RuntimeError("no model")

    with pytest.raises(RuntimeError):
        await bounded(failing(), 1.0, "a failing call")


@pytest.mark.asyncio
async def test_a_stuck_listening_check_is_dropped_for_a_stated_reason_and_the_next_segment_is_not_blocked(harness, monkeypatch):
    monkeypatch.setattr(session_actions, "_classify_seconds", lambda model: 0.2)
    original = harness.classifier.is_addressed
    state = {"first": True}

    async def hang_once(utterance, model, *, assistant_speaking, recent_exchange):
        if state["first"]:
            state["first"] = False
            await asyncio.sleep(60)
        return await original(utterance, model, assistant_speaking=assistant_speaking, recent_exchange=recent_exchange)

    harness.classifier.is_addressed = hang_once
    harness.build(entry_mode="ambient")
    await asyncio.wait_for(process(harness, "what is on my list today", score=0.9), timeout=5.0)
    assert log(harness) == [("listening_check_failed", "ambient")] and harness.turns == []
    await asyncio.wait_for(process(harness, "what is on my list today", score=0.9), timeout=5.0)
    assert log(harness)[-1] == ("orchestrator", "ambient") and harness.turns == ["what is on my list today"]


@pytest.mark.asyncio
async def test_a_stuck_task_lookup_still_runs_the_turn_with_an_empty_task_context(scripted, monkeypatch):
    monkeypatch.setattr(session_orchestrator, "ORCHESTRATOR_CONTEXT_SECONDS", 0.2)
    session = scripted.build()

    async def never(engaged, assistant_speaking, task_limit):
        await asyncio.sleep(60)

    monkeypatch.setattr(session, "_build_context", never)
    scripted.scripted.script = [call("say", "c1", text="Here is your list.")]
    await asyncio.wait_for(process(scripted, "what is on my list", cued=True), timeout=5.0)
    assert log(scripted) == [("orchestrator", "cued")] and scripted.queued_text() == ["Here is your list."]
    shown = [message.content for message in scripted.scripted.seen[0] if isinstance(message, HumanMessage)][0]
    assert "Local time:" not in shown


@pytest.mark.asyncio
async def test_a_stuck_transcription_is_logged_and_does_not_block_the_next_segment(harness, monkeypatch):
    monkeypatch.setattr(session_module, "TRANSCRIBE_TIMEOUT_SECONDS", 0.2)
    original = harness.recognizer.transcribe
    state = {"first": True}

    async def hang_once(audio, local_only=False):
        if state["first"]:
            state["first"] = False
            await asyncio.sleep(60)
        return await original(audio, local_only=local_only)

    harness.recognizer.transcribe = hang_once
    harness.build()
    await asyncio.wait_for(process(harness, "what is on my list", cued=True), timeout=5.0)
    assert log(harness) == [("transcription_timeout", "cued")]
    await asyncio.wait_for(process(harness, "what is on my list", cued=True), timeout=5.0)
    assert log(harness)[-1] == ("orchestrator", "cued")
