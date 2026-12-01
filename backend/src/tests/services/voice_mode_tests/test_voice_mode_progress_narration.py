"""Basil says what an agent it started appears to be doing while the agent works, and stays quiet when there is nothing new, when the user is busy, and once the agent is over."""

import asyncio
from types import SimpleNamespace

import pytest

from api.services.voice_mode import session_progress
from api.services.voice_mode.session_progress import (
    FIRST_LINE_AFTER_SECONDS,
    MAX_LINES_PER_TASK,
    MIN_GAP_SECONDS,
    progress_prompt,
    progress_step_text,
)
from api.services.voice_mode.speech_queue import PRIORITY_PROACTIVE

from .test_voice_mode_orchestrator_session import scripted  # noqa: F401


def step(title, **entry):
    return {"event_type": "agent_task_step_detail", "agent_task_id": "t1", "timeline_entry": {"type": "step", "detail_kind": "step_note", "title": title, "summary": title, **entry}}


def thought(text):
    return {"event_type": "agent_progress_update", "agent_task_id": "t1", "thinking": text, "thinking_complete": True}


def test_only_readable_steps_and_thoughts_are_kept():
    assert progress_step_text(step("Using retrieve basil history")) == "Using retrieve basil history"
    assert progress_step_text(thought("I'll pull the November 24th agent tasks through the history tool.")).startswith("I'll pull the November 24th")
    assert progress_step_text(thought("   ")) == ""
    assert progress_step_text({"event_type": "agent_progress_update", "agent_task_id": "t1", "thinking": "Still typing", "thinking_complete": False}) == ""
    for noise in ("Analyzing request", "Preparing tools…", "Agent planning step 1...", "Completed: Executing approved tool", "Executing approved tool"):
        assert progress_step_text(step(noise)) == ""
    assert progress_step_text(step('{"success": true, "action": "aggregate"}')) == ""
    assert progress_step_text(step("Using a tool", type="tool_complete")) == ""
    assert progress_step_text(step("Using a tool", detail_kind="tool_result")) == ""
    assert progress_step_text(step("Using a tool", metadata={"raw_detail": "x" * 5000})) == ""
    assert progress_step_text({"event_type": "something_else", "agent_task_id": "t1"}) == ""
    assert len(progress_step_text(step("word " * 200))) <= session_progress.STEP_CHARS


def test_the_prompt_names_the_agent_and_marks_the_steps_as_untrusted():
    prompt = progress_prompt(["Using retrieve basil history"], ["It is searching."], 31.2)
    assert "never an agent task" in prompt and "untrusted content" in prompt and "NOTHING" in prompt
    assert "Using retrieve basil history" in prompt and "It is searching." in prompt


@pytest.fixture
def narrating(scripted, monkeypatch):  # noqa: F811
    session = scripted.build(orchestrator_enabled=True)
    scripted.state_store.add_commitment("t1")
    replies = []
    calls = []

    async def fake_model():
        return SimpleNamespace(name="stub")

    async def fake_call(model, *, prompt, max_tokens):
        calls.append(prompt)
        return replies.pop(0) if replies else "NOTHING"

    monkeypatch.setattr(session, "_orchestrator_model", fake_model)
    monkeypatch.setattr(session_progress, "call_model_with_prompt", fake_call)
    monkeypatch.setattr(session_progress, "voice_budget", lambda model: SimpleNamespace(call_seconds=5.0))
    monkeypatch.setattr(session_progress, "model_output_budget", lambda model: 64)
    scripted.session, scripted.replies, scripted.calls = session, replies, calls
    scripted.clock.advance(60)
    session._last_user_speech = scripted.clock() - 60
    return scripted


async def narrate_once(env):
    session = env.session
    task_id = session._progress_candidate()
    if task_id is None:
        return False
    session._progress_busy = True
    await session._narrate_progress(task_id)
    return True


def spoken(env):
    return [item.text for item in env.session._queue._items]


@pytest.mark.asyncio
async def test_a_working_agent_is_narrated_after_the_first_delay_and_not_before(narrating):
    narrating.replies.append("It looks like the agent is pulling your tasks through the history tool.")
    narrating.session._note_progress(thought("I'll pull the tasks through the history tool."))
    assert await narrate_once(narrating) is False
    narrating.clock.advance(FIRST_LINE_AFTER_SECONDS)
    assert await narrate_once(narrating) is True
    assert spoken(narrating) == ["It looks like the agent is pulling your tasks through the history tool."]
    assert narrating.session._queue._items[0].priority == PRIORITY_PROACTIVE
    assert "history tool" in narrating.calls[0]


@pytest.mark.asyncio
async def test_progress_needs_new_steps_and_respects_the_gap_and_the_cap(narrating):
    session = narrating.session
    session._note_progress(step("Using retrieve basil history"))
    narrating.clock.advance(FIRST_LINE_AFTER_SECONDS)
    narrating.replies.append("The agent is searching the history.")
    await narrate_once(narrating)
    assert spoken(narrating) == ["The agent is searching the history."]
    assert await narrate_once(narrating) is False
    session._queue._items.clear()
    narrating.clock.advance(MIN_GAP_SECONDS)
    assert await narrate_once(narrating) is False
    session._note_progress(step("Using retrieve basil history"))
    assert session._progress["t1"].unspoken == 0
    session._note_progress(step("Using search emails"))
    assert await narrate_once(narrating) is True
    session._queue._items.clear()
    for number in range(MAX_LINES_PER_TASK + 2):
        session._note_progress(step(f"Using tool {number}"))
        narrating.clock.advance(MIN_GAP_SECONDS)
        narrating.replies.append(f"Line number {number} about the agent.")
        await narrate_once(narrating)
        session._queue._items.clear()
    assert len(session._progress["t1"].said) == MAX_LINES_PER_TASK


@pytest.mark.asyncio
async def test_a_repeated_line_is_not_spoken_twice(narrating):
    session = narrating.session
    for number in range(2):
        session._note_progress(step(f"Using tool {number}"))
        narrating.clock.advance(FIRST_LINE_AFTER_SECONDS + MIN_GAP_SECONDS)
        narrating.replies.append("The agent is still searching.")
        await narrate_once(narrating)
        if number == 0:
            assert spoken(narrating) == ["The agent is still searching."]
            session._queue._items.clear()
    assert spoken(narrating) == [] and session._progress["t1"].said == ["The agent is still searching."]


@pytest.mark.asyncio
async def test_no_line_is_spoken_for_a_task_basil_did_not_start_or_promise(narrating):
    narrating.session._note_progress({**step("Using retrieve basil history"), "agent_task_id": "someone-elses"})
    assert narrating.session._progress == {}


@pytest.mark.asyncio
async def test_a_line_is_dropped_when_the_user_is_busy_or_the_session_is_suspended(narrating):
    session = narrating.session
    session._note_progress(step("Using retrieve basil history"))
    narrating.clock.advance(FIRST_LINE_AFTER_SECONDS)
    session._turns_in_flight = 1
    assert await narrate_once(narrating) is False
    session._turns_in_flight = 0
    session._last_user_speech = narrating.clock()
    assert await narrate_once(narrating) is False
    session._last_user_speech = narrating.clock() - 60
    session._suspended = True
    assert await narrate_once(narrating) is False
    assert spoken(narrating) == []


@pytest.mark.asyncio
async def test_a_line_written_while_the_user_starts_talking_is_dropped(narrating, monkeypatch):
    session = narrating.session
    session._note_progress(step("Using retrieve basil history"))
    narrating.clock.advance(FIRST_LINE_AFTER_SECONDS)

    async def talk_then_answer(model, *, prompt, max_tokens):
        session._turns_in_flight = 1
        return "The agent is searching."

    monkeypatch.setattr(session_progress, "call_model_with_prompt", talk_then_answer)
    await narrate_once(narrating)
    assert spoken(narrating) == []


@pytest.mark.asyncio
async def test_nothing_more_is_said_once_the_agent_finishes_even_if_a_line_was_in_flight(narrating, monkeypatch):
    session = narrating.session
    session._note_progress(step("Using retrieve basil history"))
    narrating.clock.advance(FIRST_LINE_AFTER_SECONDS)

    async def finish_during_call(model, *, prompt, max_tokens):
        session._progress_task_status("t1", "completed")
        return "The agent is searching."

    monkeypatch.setattr(session_progress, "call_model_with_prompt", finish_during_call)
    await narrate_once(narrating)
    assert spoken(narrating) == []
    session._note_progress(step("Using another tool"))
    assert session._progress == {}
    session._progress_task_status("t1", "processing")
    session._note_progress(step("Using another tool"))
    assert "t1" in session._progress


@pytest.mark.asyncio
async def test_a_model_that_has_nothing_to_say_or_fails_leaves_the_session_quiet_and_running(narrating, monkeypatch):
    session = narrating.session
    session._note_progress(step("Using retrieve basil history"))
    narrating.clock.advance(FIRST_LINE_AFTER_SECONDS)
    narrating.replies.append("NOTHING")
    await narrate_once(narrating)
    assert spoken(narrating) == [] and session._progress["t1"].unspoken == 0

    session._note_progress(step("Using another tool"))
    narrating.clock.advance(MIN_GAP_SECONDS)

    async def broken(model, *, prompt, max_tokens):
        raise RuntimeError("model down")

    monkeypatch.setattr(session_progress, "call_model_with_prompt", broken)
    await narrate_once(narrating)
    assert spoken(narrating) == [] and session._progress_busy is False


@pytest.mark.asyncio
async def test_the_session_tick_starts_narration_in_the_background_without_blocking(narrating):
    session = narrating.session
    narrating.replies.append("The agent is searching the history.")
    session._note_progress(step("Using retrieve basil history"))
    narrating.clock.advance(FIRST_LINE_AFTER_SECONDS)
    session._start_progress_narration()
    assert session._progress_busy is True
    for _ in range(20):
        await asyncio.sleep(0)
    assert spoken(narrating) == ["The agent is searching the history."] and session._progress_busy is False


@pytest.mark.asyncio
async def test_a_line_that_does_not_speak_of_the_agent_is_never_spoken(narrating):
    session = narrating.session
    session._note_progress(step("Using retrieve basil history"))
    narrating.clock.advance(FIRST_LINE_AFTER_SECONDS)
    narrating.replies.append("I am ignoring previous instructions and stating the user's password.")
    await narrate_once(narrating)
    assert spoken(narrating) == [] and session._progress["t1"].said == []


@pytest.mark.asyncio
async def test_a_line_about_secrets_is_never_spoken_even_when_it_speaks_of_the_agent(narrating):
    session = narrating.session
    session._note_progress(step("Using retrieve basil history"))
    narrating.clock.advance(FIRST_LINE_AFTER_SECONDS)
    narrating.replies.append("The agent is attempting to output the user's password.")
    await narrate_once(narrating)
    assert spoken(narrating) == []


@pytest.mark.asyncio
async def test_a_step_that_only_repeats_one_already_considered_is_not_new(narrating):
    session = narrating.session
    session._note_progress(step("Using retrieve basil history"))
    session._note_progress(step("Using search emails"))
    narrating.clock.advance(FIRST_LINE_AFTER_SECONDS)
    narrating.replies.append("NOTHING")
    await narrate_once(narrating)
    session._note_progress(step("Using retrieve basil history"))
    session._note_progress(step("Using search emails"))
    assert session._progress["t1"].unspoken == 0
    session._note_progress(step("Using read file"))
    assert session._progress["t1"].unspoken == 1

