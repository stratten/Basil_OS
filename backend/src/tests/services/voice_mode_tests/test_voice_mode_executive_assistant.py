"""What lets the voice orchestrator act as an executive assistant: hand long work to an agent task, offer more detail, and read a finished result back."""

import json
from types import SimpleNamespace

import pytest

from datetime import datetime

from api.services.voice_mode.intent import VoiceContext
from api.services.voice_mode.model_budget import default_voice_budget
from api.services.voice_mode.orchestrator.context import build_turn_context
from api.services.voice_mode.orchestrator.depth import DEPTH_HINT, depth_hint, has_depth_cue
from api.services.voice_mode.orchestrator.result_hint import KEEP_HINT, READ_HINT, result_hint
from api.services.voice_mode.task_directory import TaskSummary
from api.services.voice_mode.orchestrator import tools as orchestrator_tools
from api.services.voice_mode.orchestrator.prompt import ORCHESTRATOR_SYSTEM_PROMPT
from api.services.voice_mode.orchestrator.tools import TurnState

from .test_voice_mode_orchestrator_parts import Recorder, recorder, tool_named  # noqa: F401  (the fixture is used by name)


def test_the_prompt_tells_the_model_to_hand_long_work_to_a_task_and_say_why_and_what_else_it_can_do():
    assert "a detailed report or analysis" in ORCHESTRATOR_SYSTEM_PROMPT
    assert "do not try to do it yourself" in ORCHESTRATOR_SYSTEM_PROMPT
    assert "a quick high-level summary in the meantime" in ORCHESTRATOR_SYSTEM_PROMPT
    assert "Never describe what the task will find." in ORCHESTRATOR_SYSTEM_PROMPT


def test_the_prompt_answers_an_unclear_level_of_detail_at_a_normal_level_and_offers_the_longer_analysis_without_starting_it():
    assert "what did I do last week" in ORCHESTRATOR_SYSTEM_PROMPT
    assert "more detailed breakdown that a background task could put together in a few minutes" in ORCHESTRATOR_SYSTEM_PROMPT
    assert "Do not start that task until they say yes" in ORCHESTRATOR_SYSTEM_PROMPT


def test_the_prompt_reads_a_finished_result_for_highlights_and_asks_before_choosing_where_or_how_to_save_it():
    assert "read_task_id set to that task's id" in ORCHESTRATOR_SYSTEM_PROMPT
    assert "names the finished task by its title and its id" in ORCHESTRATOR_SYSTEM_PROMPT
    assert "ask them with say where to put it and in what format" in ORCHESTRATOR_SYSTEM_PROMPT
    assert "Always end the turn by calling say" in ORCHESTRATOR_SYSTEM_PROMPT
    assert "you decide how much of the answer to read" in ORCHESTRATOR_SYSTEM_PROMPT and "offer to give the highlights" in ORCHESTRATOR_SYSTEM_PROMPT
    assert "never announce that you are about to look something up" in ORCHESTRATOR_SYSTEM_PROMPT


@pytest.mark.asyncio
async def test_a_long_delegated_request_is_not_cut_off_by_a_fixed_length(recorder):  # noqa: F811
    long_prompt = "Break down everything I did last week by day and by project. " * 400
    assert len(long_prompt) > 20000
    start = tool_named(recorder, TurnState(utterance="give me a detailed breakdown of last week"), "start_agent_task")
    result = json.loads(await start.ainvoke({"task_prompt": long_prompt}))
    assert result["success"] is True
    assert recorder.submit_calls[0]["agent_task"] == long_prompt.strip()


@pytest.mark.asyncio
async def test_reading_a_finished_task_is_kept_inside_what_the_model_can_take(recorder, monkeypatch):  # noqa: F811
    from api.services.agent_processing.tools.internal_basil_tools import agent_task_management_tool as management

    async def huge_detail(knowledge_service, task_id):
        return {"chain_root_id": task_id, "total_turns": 1, "turns_shown": 1, "turns": [{"id": task_id, "status": "completed", "request": "weekly report", "result": "# Week\n" + "line of the report\n" * 20000, "error": None}]}

    monkeypatch.setattr(management, "chain_detail", huge_detail)
    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: SimpleNamespace(agent_task_service=SimpleNamespace()))
    find = tool_named(recorder, TurnState(), "find_agent_tasks")
    raw = await find.ainvoke({"read_task_id": "t-1"})
    limit = default_voice_budget().tool_result_chars
    assert len(raw) <= limit
    payload = json.loads(raw)
    assert payload["success"] is True and payload["cut"] is True and payload["text"].startswith("{")


@pytest.mark.asyncio
async def test_a_small_task_result_passes_through_unchanged(recorder, monkeypatch):  # noqa: F811
    from api.services.agent_processing.tools.internal_basil_tools import agent_task_management_tool as management

    async def small_detail(knowledge_service, task_id):
        return {"chain_root_id": task_id, "total_turns": 1, "turns_shown": 1, "turns": [{"id": task_id, "status": "completed", "request": "weekly report", "result": "# Week\nShipped the panel.", "error": None}]}

    monkeypatch.setattr(management, "chain_detail", small_detail)
    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: SimpleNamespace(agent_task_service=SimpleNamespace()))
    find = tool_named(recorder, TurnState(), "find_agent_tasks")
    payload = json.loads(await find.ainvoke({"read_task_id": "t-1"}))
    assert payload["turns"][0]["result"] == "# Week\nShipped the panel." and "cut" not in payload


def test_the_say_tool_leaves_how_much_to_read_aloud_to_the_model_and_offers_highlights_for_a_table(recorder):  # noqa: F811
    say = tool_named(recorder, TurnState(), "say")
    assert "offer the highlights" in say.description and "one to three" not in say.description
    text_description = say.args_schema.model_json_schema()["properties"]["text"]["description"]
    assert "offer to give the highlights" in text_description and "full output is on screen" in text_description
    assert orchestrator_tools.SayInput is say.args_schema


@pytest.mark.parametrize("utterance", [
    "Give me a detailed breakdown of everything I did last week.",
    "Put together a full report on my meetings this month.",
    "Can you analyze my spending this quarter?",
    "I'd like an in-depth write-up of the pricing call.",
    "Do a deep dive on what the team shipped.",
])
def test_a_request_for_depth_is_noticed(utterance):
    assert has_depth_cue(utterance) is True and depth_hint(utterance) == DEPTH_HINT


@pytest.mark.parametrize("utterance", [
    "What did I do last week?",
    "Remind me to call the plumber at nine.",
    "Thanks, that's all for now.",
    "Open the settings for my models.",
    "",
])
def test_an_ordinary_request_gets_no_depth_hint(utterance):
    assert has_depth_cue(utterance) is False and depth_hint(utterance) == ""


def test_the_depth_hint_reaches_the_models_context_only_when_there_is_one():
    base = dict(engaged=True, assistant_speaking=False, focus={"active": None, "parked": []})
    now = datetime(2026, 11, 29, 12, 0)
    assert DEPTH_HINT in build_turn_context(VoiceContext(**base, depth_hint=DEPTH_HINT), now)
    assert "asking for depth" not in build_turn_context(VoiceContext(**base), now)


FINISHED = [TaskSummary("t-1", "Weekly report", "completed", "write the weekly report", "voice")]
RUNNING = [TaskSummary("t-1", "Weekly report", "running", "write the weekly report", "voice")]
ABOUT_IT = {"active": {"title": "Weekly report", "task_id": "t-1"}, "parked": []}


@pytest.mark.parametrize("utterance", ["Give me the highlights.", "What did it find?", "Walk me through it.", "Read it to me."])
def test_asking_what_a_finished_task_produced_reminds_the_model_to_read_it_first(utterance):
    assert result_hint(utterance, ABOUT_IT, FINISHED) == READ_HINT


@pytest.mark.parametrize("utterance", ["Save it as a PDF.", "Email that to Dana.", "Convert it to a Word document.", "Yeah, save it."])
def test_asking_to_do_something_with_a_finished_result_reminds_the_model_to_ask_where_and_how(utterance):
    assert result_hint(utterance, ABOUT_IT, FINISHED) == KEEP_HINT


def test_no_result_hint_when_the_conversation_is_not_about_a_finished_task():
    assert result_hint("Give me the highlights.", ABOUT_IT, RUNNING) == ""
    assert result_hint("Give me the highlights.", {"active": None, "parked": []}, FINISHED) == ""
    assert result_hint("Give me the highlights.", {"active": {"title": "Other", "task_id": "t-9"}, "parked": []}, FINISHED) == ""
    assert result_hint("What time is it?", ABOUT_IT, FINISHED) == ""
    assert result_hint("", ABOUT_IT, FINISHED) == ""

