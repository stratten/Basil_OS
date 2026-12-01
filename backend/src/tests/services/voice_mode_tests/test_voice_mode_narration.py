"""Basil talks while a lookup runs: the model writes the line, and the line is dropped when the lookup finishes first."""

import asyncio
from types import SimpleNamespace

import pytest

from api.services.voice_mode.orchestrator.ledger import ConfirmationLedger
from api.services.voice_mode.orchestrator.narration import NarrationRequest, ToolNarrator, clean_line, narration_prompt
from api.services.voice_mode.orchestrator.tools import MAX_SAYS_PER_TURN, ToolHooks, TurnState

from .support import FakeClock


def make_hooks(spoken, pending=None):
    return ToolHooks(
        speak=spoken.append,
        ledger=ConfirmationLedger(FakeClock()),
        submission_service=lambda: SimpleNamespace(),
        on_task_started=None,
        waiting_task_ids=lambda: set(),
        answer_task=None,
        speech_pending=pending,
    )


def look_up(call_id="c1", name="look_back"):
    return {"id": call_id, "name": name, "args": {"query": "last week"}, "status": None, "result": ""}


async def let_tasks_run():
    for _ in range(5):
        await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_a_lookup_that_is_still_running_when_the_line_is_ready_gets_the_line():
    spoken = []
    turn = TurnState(utterance="what did I do last week")
    seen = []

    async def compose(request):
        seen.append(request)
        return "Let me search through your activity history."

    narrator = ToolNarrator(compose, make_hooks(spoken), turn)
    narrator.tool_requested(look_up())
    await let_tasks_run()
    assert spoken == ["Let me search through your activity history."] and turn.narrated == spoken
    assert turn.said == [] and turn.has_side_effects() is False
    assert seen[0].tool == "look_back" and seen[0].arguments == {"query": "last week"} and seen[0].lines_while_waiting == 0
    await narrator.cancel_all()


@pytest.mark.asyncio
async def test_a_lookup_that_finishes_before_the_line_is_ready_is_silent():
    spoken = []
    gate = asyncio.Event()
    canceled = []

    async def compose(request):
        try:
            await gate.wait()
        except asyncio.CancelledError:
            canceled.append(True)
            raise
        return "Let me look."

    narrator = ToolNarrator(compose, make_hooks(spoken), TurnState(utterance="q"))
    narrator.tool_requested(look_up())
    await let_tasks_run()
    narrator.tool_finished("c1")
    gate.set()
    await let_tasks_run()
    assert spoken == [] and canceled == [True]


@pytest.mark.asyncio
async def test_a_slow_lookup_gets_a_progress_line_only_after_the_first_has_finished_playing():
    spoken = []
    playing = {"now": True}
    requests = []
    lines = iter(["Let me search the history.", "Give me a couple more seconds to review what comes back."])

    async def compose(request):
        requests.append(request)
        return next(lines, "")

    narrator = ToolNarrator(compose, make_hooks(spoken, pending=lambda: playing["now"]), TurnState(utterance="q"))
    narrator.tool_requested(look_up())
    await asyncio.sleep(0.05)
    assert spoken == ["Let me search the history."] and len(requests) == 1
    playing["now"] = False
    await asyncio.sleep(0.4)
    assert spoken == ["Let me search the history.", "Give me a couple more seconds to review what comes back."]
    assert requests[1].lines_while_waiting == 1 and requests[1].said_this_turn == ["Let me search the history."]
    await narrator.cancel_all()


@pytest.mark.asyncio
async def test_the_model_can_decline_to_say_anything():
    spoken = []

    async def compose(request):
        return ""

    narrator = ToolNarrator(compose, make_hooks(spoken, pending=lambda: False), TurnState(utterance="q"))
    narrator.tool_requested(look_up())
    await let_tasks_run()
    assert spoken == []


@pytest.mark.asyncio
async def test_a_model_failure_is_silent_and_never_reaches_the_turn():
    spoken = []

    async def compose(request):
        raise RuntimeError("model unavailable")

    narrator = ToolNarrator(compose, make_hooks(spoken), TurnState(utterance="q"))
    narrator.tool_requested(look_up())
    await let_tasks_run()
    await narrator.cancel_all()
    assert spoken == []


@pytest.mark.asyncio
@pytest.mark.parametrize("name", ["say", "show", "start_agent_task", "ask_to_confirm", "reply_to_task"])
async def test_only_lookups_are_narrated(name):
    spoken = []
    calls = []

    async def compose(request):
        calls.append(request)
        return "Working on it."

    narrator = ToolNarrator(compose, make_hooks(spoken), TurnState(utterance="q"))
    narrator.tool_requested(look_up(name=name))
    await let_tasks_run()
    assert calls == [] and spoken == []


@pytest.mark.asyncio
async def test_narration_stops_at_what_a_turn_may_say():
    spoken = []
    turn = TurnState(utterance="q", said=["one", "two", "three"])

    async def compose(request):
        return f"line {len(turn.narrated)}"

    narrator = ToolNarrator(compose, make_hooks(spoken, pending=lambda: False), turn)
    narrator.tool_requested(look_up())
    await asyncio.sleep(0.05)
    assert len(spoken) == MAX_SAYS_PER_TURN - 3
    await narrator.cancel_all()


@pytest.mark.asyncio
async def test_a_hook_that_cannot_tell_when_speech_ends_gets_one_line_only():
    spoken = []

    async def compose(request):
        return "Let me look."

    narrator = ToolNarrator(compose, make_hooks(spoken, pending=None), TurnState(utterance="q"))
    narrator.tool_requested(look_up())
    await asyncio.sleep(0.05)
    assert spoken == ["Let me look."]


def test_the_prompt_gives_the_model_the_request_the_tool_and_what_was_said_and_allows_silence():
    prompt = narration_prompt(NarrationRequest("what did I do last week", "look_back", {"query": "x" * 5000}, ["Okay."], 3.2, 1))
    assert "what did I do last week" in prompt and "look_back" in prompt and "Okay." in prompt and "3.2" in prompt
    assert "NOTHING" in prompt and "untrusted" in prompt
    assert len(prompt) < 4000


@pytest.mark.parametrize(
    "reply,expected",
    [
        ("I'm checking our notes from the March call.", "I'm checking our notes from the March call."),
        ("<think>The user wants pricing.</think>\n\"Let me search the history.\"\nExtra line.", "Let me search the history."),
        ("NOTHING", ""),
        ("nothing.", ""),
        ("", ""),
        ("<think>unfinished", ""),
    ],
)
def test_the_models_reply_is_cleaned_down_to_one_sentence_or_nothing(reply, expected):
    assert clean_line(reply) == expected


@pytest.mark.asyncio
async def test_a_turn_still_working_with_nothing_started_gets_an_opening_line_about_the_request():
    spoken = []
    turn = TurnState(utterance="give me a breakdown of last week")
    seen = []

    async def compose(request):
        seen.append(request)
        return "Let me look into last week for you."

    narrator = ToolNarrator(compose, make_hooks(spoken), turn, start_delay_seconds=0)
    narrator.turn_started()
    await let_tasks_run()
    assert spoken == ["Let me look into last week for you."] and turn.narrated == spoken and turn.said == []
    assert seen[0].tool == "" and seen[0].utterance == "give me a breakdown of last week"
    assert "none yet" in narration_prompt(seen[0])
    await narrator.cancel_all()


@pytest.mark.asyncio
async def test_a_turn_that_answers_before_the_delay_is_never_preceded_by_an_opening_line():
    spoken = []
    called = []

    async def compose(request):
        called.append(request)
        return "Let me look."

    narrator = ToolNarrator(compose, make_hooks(spoken), TurnState(utterance="q"), start_delay_seconds=30)
    narrator.turn_started()
    await let_tasks_run()
    await narrator.cancel_all()
    assert spoken == [] and called == []


@pytest.mark.asyncio
async def test_an_opening_line_is_dropped_when_the_answer_or_a_lookup_arrives_while_it_is_being_written():
    gate = asyncio.Event()
    spoken = []
    turn = TurnState(utterance="q")

    async def compose(request):
        await gate.wait()
        return "Let me look."

    narrator = ToolNarrator(compose, make_hooks(spoken), turn, start_delay_seconds=0)
    narrator.turn_started()
    await let_tasks_run()
    turn.said.append("Here is the answer.")
    gate.set()
    await let_tasks_run()
    assert spoken == []
    await narrator.cancel_all()

    spoken2 = []
    gate2 = asyncio.Event()

    async def compose2(request):
        await gate2.wait()
        return "Let me look."

    narrator2 = ToolNarrator(compose2, make_hooks(spoken2), TurnState(utterance="q"), start_delay_seconds=0)
    narrator2.turn_started()
    await let_tasks_run()
    narrator2.tool_requested(look_up())
    gate2.set()
    await let_tasks_run()
    assert spoken2.count("Let me look.") == 1
    await narrator2.cancel_all()

