"""An answer with substance is written to the pane in full, what is spoken is whatever the model judged suits listening, and every size involved follows the model's own budget."""

import json
from datetime import datetime
from types import SimpleNamespace

import pytest

from api.services.voice_mode.intent import VoiceContext
from api.services.voice_mode.model_budget import voice_budget
from api.services.voice_mode.orchestrator.context import build_turn_context
from api.services.voice_mode.orchestrator.ledger import ConfirmationLedger
from api.services.voice_mode.orchestrator.tools import ToolHooks, TurnState, create_orchestrator_tools
from api.services.voice_mode.speech_text import spoken_lead
from api.services.voice_mode.task_directory import TaskSummary

from .support import FakeClock

SMALL = voice_budget(SimpleNamespace(context_window=8192, max_output_tokens=2048, max_tokens=2048))
LARGE = voice_budget(SimpleNamespace(context_window=200000, max_output_tokens=16000, max_tokens=16000))


def say_tool(budget=None):
    heard = []

    def speak(text, priority=None, shown=None):
        heard.append((text, shown))

    hooks = ToolHooks(
        speak=speak,
        ledger=ConfirmationLedger(FakeClock()),
        submission_service=lambda: SimpleNamespace(),
        on_task_started=None,
        waiting_task_ids=lambda: set(),
        answer_task=None,
    )
    tools = {tool.name: tool for tool in create_orchestrator_tools(hooks, TurnState(utterance="q"), budget=budget)}
    return tools["say"], heard


@pytest.mark.asyncio
async def test_details_are_shown_in_full_and_the_text_is_spoken_as_the_model_wrote_it():
    tool, heard = say_tool(LARGE)
    details = "## Yesterday\n\n| Time | What |\n| --- | --- |\n| 9am | Pricing call |\n\n" + "More detail. " * 400
    text = "The full breakdown is on screen as a table. Would you like me to run through the highlights?"
    result = json.loads(await tool.coroutine(text=text, details=details))
    assert result["spoken"] is True and heard == [(text, details.strip())]


@pytest.mark.asyncio
async def test_a_long_spoken_answer_is_not_cut_to_a_fixed_length():
    tool, heard = say_tool(LARGE)
    answer = "Here is what happened this week. " + "You worked on several things and made good progress on each. " * 40
    await tool.coroutine(text=answer)
    assert heard == [(answer.strip(), None)] and len(heard[0][0]) > 400


@pytest.mark.asyncio
async def test_spoken_text_is_bounded_only_by_what_the_model_can_write():
    tool, heard = say_tool(SMALL)
    await tool.coroutine(text="A sentence that goes on and on. " * 2000)
    spoken, shown = heard[0]
    assert shown is None and 0 < len(spoken) <= SMALL.answer_chars


@pytest.mark.asyncio
async def test_a_table_in_the_spoken_text_is_refused_once_with_what_to_say_instead():
    from api.services.voice_mode.orchestrator.tools import UNSPEAKABLE_TEXT_GUIDANCE

    tool, heard = say_tool(LARGE)
    table = "Here are your meetings:\n\n| Title | Date |\n|---|---|\n| Review | Nov 18 |"
    result = json.loads(await tool.coroutine(text=table))
    assert result == {"spoken": False, "error": UNSPEAKABLE_TEXT_GUIDANCE} and heard == []
    await tool.coroutine(text="The full table is on screen. Would you like the highlights?", details=table)
    assert heard == [("The full table is on screen. Would you like the highlights?", table)]


@pytest.mark.asyncio
async def test_a_model_that_sends_the_table_in_the_spoken_text_again_gets_it_shown_not_read():
    tool, heard = say_tool(LARGE)
    table = "Here are your meetings:\n\n| Title | Date |\n|---|---|\n| Review | Nov 18 |"
    await tool.coroutine(text=table)
    result = json.loads(await tool.coroutine(text=table))
    assert result["spoken"] is True and heard == [(table, table)]


@pytest.mark.asyncio
async def test_code_in_the_spoken_text_is_refused_too_but_a_pipe_in_a_sentence_is_not():
    tool, heard = say_tool(LARGE)
    assert json.loads(await tool.coroutine(text="Run this:\n```\nls -la\n```"))["spoken"] is False
    assert json.loads(await tool.coroutine(text="Use the pipe | symbol to chain commands."))["spoken"] is True


@pytest.mark.asyncio
async def test_a_short_answer_is_only_spoken():
    tool, heard = say_tool(LARGE)
    await tool.coroutine(text="Three thousand.")
    assert heard == [("Three thousand.", None)]


@pytest.mark.asyncio
async def test_a_written_answer_is_bounded_by_what_the_model_can_write():
    tool, heard = say_tool(SMALL)
    await tool.coroutine(text="Done.", details="x" * (SMALL.answer_chars + 5000))
    assert len(heard[0][1]) == SMALL.answer_chars


def test_the_spoken_lead_is_whole_sentences_and_always_has_the_first_one():
    text = "First sentence is here. Second sentence is here. Third sentence is here."
    assert spoken_lead(text, 60) == "First sentence is here. Second sentence is here."
    assert spoken_lead(text, 5) == "First sentence is here."
    assert spoken_lead("## Heading\n\n- One item\n- Two items", 400) == "Heading. One item. Two items."


def tasks(count):
    return [TaskSummary(task_id=f"t-{index}", title=f"Task {index}", status="completed", request="", origin="other") for index in range(count)]


def test_the_turn_context_lists_more_tasks_and_longer_lines_for_a_larger_model():
    exchange = [{"role": "user", "text": f"line {index} " + "w" * 1500} for index in range(30)]
    context = VoiceContext(engaged=True, assistant_speaking=False, focus={"active": None, "parked": []}, recent_tasks=tasks(60), recent_exchange=exchange)
    small = build_turn_context(context, datetime(2026, 11, 27, 9, 5), SMALL)
    large = build_turn_context(context, datetime(2026, 11, 27, 9, 5), LARGE)
    assert small.count("(task id t-") == SMALL.context_tasks == 8 and large.count("(task id t-") == LARGE.context_tasks == 60
    assert small.count("- user: line") == SMALL.exchange_lines and large.count("- user: line") == 30
    assert max(len(line) for line in large.splitlines()) > max(len(line) for line in small.splitlines())
