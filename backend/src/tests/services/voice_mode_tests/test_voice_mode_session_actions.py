import asyncio

import pytest

from api.services.voice_mode import session_actions, session_support as support
from api.services.voice_mode.focus import FocusItem
from api.services.voice_mode.session_support import ListeningCheckUnavailable
from api.services.voice_mode.speech_queue import PRIORITY_PROACTIVE, PRIORITY_REPLY



@pytest.mark.asyncio
async def test_model_resolution_is_cached_and_misses_retry_sooner(harness, monkeypatch):
    session = harness.build()
    loads = []

    async def loader():
        loads.append(1)
        return None if len(loads) == 1 else harness.models.configured

    assert await session._cached_model("k", loader) is None
    assert await session._cached_model("k", loader) is None and len(loads) == 1
    harness.clock.advance(session_actions.MODEL_MISS_CACHE_SECONDS + 1)
    assert await session._cached_model("k", loader) is harness.models.configured and len(loads) == 2
    harness.clock.advance(session_actions.MODEL_CACHE_SECONDS - 1)
    assert await session._cached_model("k", loader) is harness.models.configured and len(loads) == 2

    async def broken():
        raise RuntimeError("no models")

    assert await session._cached_model("broken", broken) is None


@pytest.mark.asyncio
async def test_callers_that_arrive_during_a_model_load_share_it_and_a_timed_out_caller_does_not_cancel_it(harness):
    session = harness.build()
    release = asyncio.Event()
    loads = []

    async def slow():
        loads.append(1)
        await release.wait()
        return harness.models.local

    first = asyncio.ensure_future(session._cached_model("slow", slow))
    second = asyncio.ensure_future(session._cached_model("slow", slow))
    await asyncio.sleep(0)
    abandoned, _ = await support.bounded(session._cached_model("slow", slow), 0.05, "the model")
    assert abandoned is False and len(loads) == 1
    release.set()
    assert await first is harness.models.local and await second is harness.models.local and len(loads) == 1
    assert await session._cached_model("slow", slow) is harness.models.local and len(loads) == 1 and session._model_loads == {}


@pytest.mark.asyncio
async def test_the_models_for_the_first_utterance_are_loaded_when_the_session_starts(harness):
    wake_word = harness.build(entry_mode="wake_word")
    await wake_word._warm_up_model()
    assert set(wake_word._model_cache) == {"local"} and wake_word._model_cache["local"][1] is harness.models.local
    ambient = harness.build(entry_mode="ambient")
    await ambient._warm_up_model()
    assert ambient._model_cache["local"][1] is harness.models.local


@pytest.mark.asyncio
async def test_a_failing_model_warm_up_is_swallowed(harness, monkeypatch):
    session = harness.build(entry_mode="ambient")

    async def boom():
        raise RuntimeError("no model")

    monkeypatch.setattr(session, "_listening_model", boom)
    await session._warm_up_model()


@pytest.mark.asyncio
async def test_the_listening_check_needs_a_model_and_says_why_when_it_cannot_be_made(harness, monkeypatch):
    session = harness.build()
    assert await session._listening_check("draft a note to the landlord", assistant_speaking=False) is True
    assert harness.classifier.calls[0].model is harness.models.local and harness.classifier.calls[0].recent_exchange == []
    harness.classifier.verdicts = [False]
    assert await session._listening_check("see you at lunch", assistant_speaking=True) is False
    assert harness.classifier.calls[-1].assistant_speaking is True

    async def hang(*args, **kwargs):
        await asyncio.sleep(60)

    monkeypatch.setattr(session_actions, "_classify_seconds", lambda model: 0.05)
    harness.classifier.is_addressed = hang
    with pytest.raises(ListeningCheckUnavailable) as stuck:
        await session._listening_check("draft a note to the landlord", assistant_speaking=False)
    assert stuck.value.reason == "listening_check_failed"

    async def undecided(*args, **kwargs):
        return None

    harness.classifier.is_addressed = undecided
    with pytest.raises(ListeningCheckUnavailable) as failed:
        await session._listening_check("draft a note to the landlord", assistant_speaking=False)
    assert failed.value.reason == "listening_check_failed"
    session._model_cache.clear()

    async def none(usage):
        return None

    monkeypatch.setattr(session_actions, "resolve_local_model", none)
    with pytest.raises(ListeningCheckUnavailable) as missing:
        await session._listening_check("draft a note to the landlord", assistant_speaking=False)
    assert missing.value.reason == "no_local_model"


@pytest.mark.asyncio
async def test_speak_ignores_blank_text_and_remembers_the_exchange(harness):
    session = harness.build()
    session._speak("   ")
    session._speak("Hello there.", PRIORITY_PROACTIVE)
    assert harness.queued_text() == ["Hello there."]
    assert list(session._recent) == [{"role": "assistant", "text": "Hello there."}]
    session._speak("A short reply.")
    assert harness.queued_text() == ["A short reply.", "Hello there."]
    assert session._queue._items[0].priority == PRIORITY_REPLY and session._queue._items[1].priority == PRIORITY_PROACTIVE


@pytest.mark.asyncio
async def test_the_instant_verbs_stop_pause_end_and_set_aside(harness):
    session = harness.build()
    await session._execute_verb("stop_speaking")
    assert "stop_playback" in harness.websocket.types()
    await session._execute_verb("pause_listening")
    assert session._ambient_paused_until == harness.clock.now + session_actions.PAUSE_SECONDS
    assert harness.queued_text() == [support.PAUSED_TEXT]
    await session._execute_verb("park_focus")
    assert harness.queued_text()[-1] == support.NOTHING_PARKED_TEXT
    item = FocusItem("task", "Report", "t1")
    session._focus.set_active(item)
    await session._execute_verb("park_focus")
    assert session._focus.active is None and item in session._focus.parked and harness.queued_text()[-1] == support.PARKED_TEXT
    await session._execute_verb("end_session")
    assert support.ENDING_TEXT in harness.queued_text()
    session._queue._items.clear()
    await harness.settle()
    assert session._close_reason == "user_request"


@pytest.mark.asyncio
async def test_end_session_waits_for_its_goodbye_then_gives_up_after_the_timeout(harness, monkeypatch):
    session = harness.build()
    session._queue.enqueue("still talking")
    sleeps = []

    async def fast_sleep(seconds):
        sleeps.append(seconds)
        harness.clock.advance(10.0)

    monkeypatch.setattr(session_actions.asyncio, "sleep", fast_sleep)
    await session._close_after_speech("user_request")
    assert sleeps and session._close_reason == "user_request"
