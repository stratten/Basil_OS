import json
from types import SimpleNamespace
from typing import Any, List, Optional

import pytest
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field

from api.services.voice_mode.orchestrator.runtime import VoiceOrchestrator, _trim_history
from api.services.voice_mode.orchestrator.tools import ToolHooks

from .support import FakeClock


class ScriptedChatModel(BaseChatModel):
    """Plays back prepared replies and records what it was shown."""

    script: List[Any] = Field(default_factory=list)
    seen: List[Any] = Field(default_factory=list)

    @property
    def _llm_type(self) -> str:
        return "scripted"

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages: List[BaseMessage], stop: Optional[List[str]] = None, run_manager=None, **kwargs) -> ChatResult:
        self.seen.append(list(messages))
        reply = self.script.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return ChatResult(generations=[ChatGeneration(message=reply)])


def call(name, call_id, **arguments):
    return AIMessage(content="", tool_calls=[{"name": name, "args": arguments, "id": call_id}])


@pytest.fixture
def orchestrator_env(monkeypatch):
    from api.services.agent_processing.lifecycle.execution_graph import agent_executor_factory
    from api.services.agent_processing.tools.internal_basil_tools import separate_agent_task_tool
    from api.core.models.reasoning import model_runtime_profile
    from api.services.voice_mode.orchestrator import ledger

    model = ScriptedChatModel()
    submitted = []

    class Submitter:
        async def process_agent_task_direct(self, **kwargs):
            submitted.append(kwargs)
            return {"success": True}

    monkeypatch.setattr(agent_executor_factory, "create_langchain_llm_from_model", lambda loaded: model)
    monkeypatch.setattr(model_runtime_profile, "resolve_runtime_model_profile", lambda loaded: None)
    monkeypatch.setattr(separate_agent_task_tool, "_direct_submitter", lambda service: Submitter())
    spoken = []
    started = []

    async def on_started(task_id, prompt):
        started.append(task_id)

    async def answer(task_id, text):
        return True

    hooks = ToolHooks(
        speak=spoken.append,
        ledger=ledger.ConfirmationLedger(FakeClock()),
        submission_service=lambda: SimpleNamespace(),
        on_task_started=on_started,
        waiting_task_ids=lambda: set(),
        answer_task=answer,
    )
    return SimpleNamespace(model=model, spoken=spoken, started=started, submitted=submitted, hooks=hooks, orchestrator=VoiceOrchestrator(hooks))


@pytest.mark.asyncio
async def test_a_simple_answer_is_spoken_and_the_turn_ends_without_another_model_call(orchestrator_env):
    env = orchestrator_env
    env.model.script = [call("say", "c1", text="Three thousand."), AIMessage(content="should never be asked for")]
    turn = await env.orchestrator.run_turn("what's two hundred times fifteen", "context", env.model)
    assert env.spoken == ["Three thousand."] and turn.said == ["Three thousand."]
    assert len(env.model.seen) == 1 and len(env.model.script) == 1


@pytest.mark.asyncio
async def test_a_request_for_work_starts_a_task_then_speaks_and_stops(orchestrator_env):
    env = orchestrator_env
    env.model.script = [
        call("start_agent_task", "c1", task_prompt="Research the three best standing desks under five hundred dollars and compare them."),
        call("say", "c2", text="I've started researching standing desks."),
        AIMessage(content="never reached"),
    ]
    turn = await env.orchestrator.run_turn("research standing desks", "context", env.model)
    assert len(env.submitted) == 1 and env.submitted[0]["display_prompt_markdown"] == "research standing desks"
    assert env.started == turn.started_task_ids and len(env.started) == 1
    assert env.spoken == ["I've started researching standing desks."]
    assert len(env.model.script) == 1


@pytest.mark.asyncio
async def test_asking_to_confirm_ends_the_turn_and_waits(orchestrator_env):
    env = orchestrator_env
    env.model.script = [call("ask_to_confirm", "c1", question="Stop the export?", task_ids=["t-1"]), AIMessage(content="never reached")]
    turn = await env.orchestrator.run_turn("cancel the export", "context", env.model)
    assert turn.awaiting_confirmation is True and env.spoken == ["Stop the export?"]
    assert env.hooks.ledger.pending is not None and len(env.model.script) == 1


@pytest.mark.asyncio
async def test_a_plain_text_reply_is_spoken_with_its_reasoning_removed(orchestrator_env):
    env = orchestrator_env
    env.model.script = [AIMessage(content="<think>the user greets me</think>Hello there.")]
    await env.orchestrator.run_turn("hi", "context", env.model)
    assert env.spoken == ["Hello there."]


@pytest.mark.asyncio
async def test_an_empty_reply_speaks_nothing(orchestrator_env):
    env = orchestrator_env
    env.model.script = [AIMessage(content="<think>hmm</think>")]
    turn = await env.orchestrator.run_turn("hi", "context", env.model)
    assert env.spoken == [] and turn.said == []


@pytest.mark.asyncio
async def test_a_model_failure_raises_and_leaves_the_history_untouched(orchestrator_env):
    env = orchestrator_env
    env.model.script = [call("say", "c1", text="First."), RuntimeError("model crashed")]
    await env.orchestrator.run_turn("one", "context", env.model)
    before = list(env.orchestrator._history)
    env.model.script = [RuntimeError("model crashed")]
    with pytest.raises(Exception):
        await env.orchestrator.run_turn("two", "context", env.model)
    assert env.orchestrator._history == before


@pytest.mark.asyncio
async def test_the_next_turn_sees_the_earlier_turns_but_with_fresh_context(orchestrator_env):
    env = orchestrator_env
    env.model.script = [call("say", "c1", text="First answer."), call("say", "c2", text="Second answer.")]
    await env.orchestrator.run_turn("first question", "context one", env.model)
    await env.orchestrator.run_turn("second question", "context two", env.model)
    shown = [message.content for message in env.model.seen[1] if isinstance(message, HumanMessage)]
    assert shown[0] == "first question"
    assert "context two" in shown[1] and "second question" in shown[1]
    assert not any("context one" in str(text) for text in shown)
    assert any(isinstance(message, ToolMessage) and message.name == "say" for message in env.model.seen[1])


@pytest.mark.asyncio
async def test_turns_run_one_at_a_time(orchestrator_env):
    import asyncio

    env = orchestrator_env
    env.model.script = [call("say", "c1", text="One."), call("say", "c2", text="Two.")]
    await asyncio.gather(env.orchestrator.run_turn("a", "c", env.model), env.orchestrator.run_turn("b", "c", env.model))
    assert sorted(env.spoken) == ["One.", "Two."]


def test_trimmed_history_always_starts_on_a_user_message():
    messages = [HumanMessage(content="u" * 100) if index % 6 == 0 else AIMessage(content="a" * 100) for index in range(60)]
    trimmed = _trim_history(messages, 1000)
    assert 0 < len(trimmed) <= 10 and isinstance(trimmed[0], HumanMessage) and trimmed[-1] is messages[-1]
    assert _trim_history([AIMessage(content="orphan")], 1000) == []


def test_history_is_kept_to_the_models_budget_not_to_a_message_count():
    messages = [HumanMessage(content="u" * 100) if index % 2 == 0 else AIMessage(content="a" * 100) for index in range(200)]
    assert len(_trim_history(messages, 50_000)) == 200 - (200 % 2) or len(_trim_history(messages, 50_000)) > 24
    assert len(_trim_history(messages, 50_000)) > len(_trim_history(messages, 5_000)) > 24


def test_a_system_note_is_remembered_for_the_next_turn(orchestrator_env):
    orchestrator_env.orchestrator.note_system_event("The user answered no.")
    assert [message.content for message in orchestrator_env.orchestrator._history] == ["The user answered no."]
    orchestrator_env.orchestrator.reset()
    assert orchestrator_env.orchestrator._history == []


@pytest.mark.asyncio
async def test_the_same_call_repeated_three_times_ends_the_turn_and_flags_the_loop(orchestrator_env):
    env = orchestrator_env
    repeat = lambda index: call("find_agent_tasks", f"c{index}", text="invoice")
    env.model.script = [repeat(1), repeat(2), repeat(3), AIMessage(content="never reached")]
    turn = await env.orchestrator.run_turn("find the invoice task", "context", env.model)
    assert turn.looped is True and [item["name"] for item in turn.tool_calls] == ["find_agent_tasks"] * 3
    assert len(env.model.script) == 1 and env.spoken == []


@pytest.mark.asyncio
async def test_two_identical_calls_are_tolerated_as_a_retry(orchestrator_env):
    env = orchestrator_env
    env.model.script = [call("find_agent_tasks", "c1", text="invoice"), call("find_agent_tasks", "c2", text="invoice"), call("say", "c3", text="Nothing found.")]
    turn = await env.orchestrator.run_turn("find the invoice task", "context", env.model)
    assert turn.looped is False and env.spoken == ["Nothing found."]


@pytest.mark.asyncio
async def test_a_failed_turn_carries_what_it_did_so_far_on_the_exception(orchestrator_env):
    env = orchestrator_env
    env.model.script = [call("find_agent_tasks", "c1", text="invoice"), RuntimeError("model crashed")]
    with pytest.raises(Exception) as caught:
        await env.orchestrator.run_turn("find the invoice task", "context", env.model)
    partial = caught.value.orchestrator_turn
    assert [item["name"] for item in partial.tool_calls] == ["find_agent_tasks"] and partial.total_seconds >= 0.0


@pytest.mark.asyncio
async def test_a_model_that_keeps_searching_with_different_arguments_ends_the_turn_quietly_and_leaves_clean_history(orchestrator_env):
    env = orchestrator_env
    env.model.script = [call("find_agent_tasks", f"c{index}", text=f"thing {index}") for index in range(20)]
    turn = await env.orchestrator.run_turn("do the thing from before", "context", env.model)
    assert turn.looped is True and env.spoken == [] and len(turn.tool_calls) >= 3
    last = env.orchestrator._history[-1]
    assert not (isinstance(last, AIMessage) and last.tool_calls)
    env.model.script = [call("say", "n1", text="Three thousand.")]
    follow_up = await env.orchestrator.run_turn("what's two hundred times fifteen", "context", env.model)
    assert follow_up.looped is False and env.spoken == ["Three thousand."]


@pytest.mark.asyncio
async def test_a_lookup_starts_its_narration_and_ends_it_when_the_result_arrives(orchestrator_env):
    import asyncio

    env = orchestrator_env
    started = []
    canceled = []

    def composer_for(model, budget):
        async def compose(request):
            started.append(request.tool)
            try:
                await asyncio.sleep(30)
            except asyncio.CancelledError:
                canceled.append(request.tool)
                raise
            return "never spoken"

        return compose

    orchestrator = VoiceOrchestrator(env.hooks, narration_composer=composer_for)
    env.model.script = [call("find_agent_tasks", "c1", text="invoice"), call("say", "c2", text="Nothing found.")]
    turn = await orchestrator.run_turn("find the invoice task", "context", env.model)
    assert started == ["find_agent_tasks"] and canceled == ["find_agent_tasks"]
    assert env.spoken == ["Nothing found."] and turn.narrated == []


@pytest.mark.asyncio
async def test_a_say_refused_for_a_table_lets_the_model_say_it_again_and_then_the_turn_ends(orchestrator_env):
    env = orchestrator_env
    table = "Your meetings:\n\n| Title | Date |\n|---|---|\n| Review | Nov 18 |"
    env.model.script = [
        call("say", "c1", text=table),
        call("say", "c2", text="The full table is on screen. Would you like the highlights?", details=table),
        AIMessage(content="never reached"),
    ]
    import dataclasses

    spoken = []

    def speak(text, priority=None, shown=None):
        spoken.append((text, shown))

    orchestrator = VoiceOrchestrator(dataclasses.replace(env.hooks, speak=speak))
    turn = await orchestrator.run_turn("what meetings did I have", "context", env.model)
    assert spoken == [("The full table is on screen. Would you like the highlights?", table)]
    assert turn.said == ["The full table is on screen. Would you like the highlights?"] and len(env.model.script) == 1
