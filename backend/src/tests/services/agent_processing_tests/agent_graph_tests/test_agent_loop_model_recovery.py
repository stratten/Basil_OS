"""Tests for per-call model recovery inside the inner agent loop."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

import api.services.model_usage_service as model_usage_service
from api.services.agent_processing.lifecycle.execution_graph.agent_execution_core import (
    ModelUnavailableBeforeFirstResponse,
)
from api.services.agent_processing.lifecycle.execution_graph.agent_loop_model_recovery import (
    COMPACTED_TOOL_RESULT,
    EMPTY_GENERATION_MESSAGE,
    MAX_COMPACTION_LEVEL,
    THREAD_COMPACTION_LEVEL,
    TRANSIENT_RETRIES,
    AgentRunFlags,
    ModelRecoveryMiddleware,
    compact_messages,
    max_compaction_level,
    tool_result_log_fields,
)
from api.services.agent_processing.lifecycle.execution_graph.conversation_turns import (
    RECAP_HEADER,
    is_turn_input,
    mark_turn_input,
)
from api.services.agent_processing.lifecycle.execution_graph.llama_cpp_langchain_adapter import (
    LocalModelContextWindowExceeded,
)
from api.services.agent_processing.lifecycle.execution_graph.model_errors import TransientModelError


class StubRequest:
    def __init__(self, messages):
        self.messages = list(messages)

    def override(self, **kwargs):
        return StubRequest(kwargs.get("messages", self.messages))


class StubRequestWithSystem(StubRequest):
    """A request that carries a system prompt, the part of every call that no compaction level can shrink."""

    def __init__(self, messages, system_prompt):
        super().__init__(messages)
        self.system_prompt = system_prompt

    def override(self, **kwargs):
        return StubRequestWithSystem(kwargs.get("messages", self.messages), self.system_prompt)


def _conversation_with_tool_results(count: int, task_chars: int = 50_000):
    messages = [HumanMessage(content="x" * task_chars)]
    for index in range(count):
        call_id = f"call-{index}"
        messages.append(
            AIMessage(content="", tool_calls=[{"name": "shell_service_execute_command", "args": {}, "id": call_id, "type": "tool_call"}])
        )
        messages.append(ToolMessage(content=f"result-{index}", tool_call_id=call_id))
    return messages


def _middleware(flags=None, completed_model_calls=1):
    middleware = ModelRecoveryMiddleware(flags or AgentRunFlags(), completed_model_calls=completed_model_calls)
    middleware.backoff_base_seconds = 0
    return middleware


def _tool_contents(messages):
    return [message.content for message in messages if isinstance(message, ToolMessage)]


def test_compaction_level_one_keeps_three_recent_tool_results():
    compacted = compact_messages(_conversation_with_tool_results(5), 1)

    assert _tool_contents(compacted) == [
        COMPACTED_TOOL_RESULT,
        COMPACTED_TOOL_RESULT,
        "result-2",
        "result-3",
        "result-4",
    ]
    assert compacted[0].content == "x" * 50_000


def test_compaction_level_two_keeps_one_result_and_trims_task_text():
    compacted = compact_messages(_conversation_with_tool_results(3), 2, actual_tokens=9_000, max_tokens=8_000)

    assert _tool_contents(compacted) == [COMPACTED_TOOL_RESULT, COMPACTED_TOOL_RESULT, "result-2"]
    assert len(compacted[0].content) < 50_000


def test_compaction_never_mutates_the_original_messages():
    original = _conversation_with_tool_results(5)

    compact_messages(original, 2, actual_tokens=9_000, max_tokens=8_000)

    assert _tool_contents(original) == [f"result-{index}" for index in range(5)]


@pytest.mark.asyncio
async def test_typed_transient_error_retries_then_succeeds():
    attempts = []

    async def handler(_request):
        attempts.append(1)
        if len(attempts) <= TRANSIENT_RETRIES:
            raise TransientModelError("busy")
        return AIMessage(content="ok")

    response = await _middleware().awrap_model_call(StubRequest([HumanMessage(content="hi")]), handler)

    assert response.content == "ok"
    assert len(attempts) == TRANSIENT_RETRIES + 1


@pytest.mark.asyncio
async def test_transient_error_reraises_after_retries():
    attempts = []

    async def handler(_request):
        attempts.append(1)
        raise TransientModelError("still busy")

    with pytest.raises(TransientModelError):
        await _middleware().awrap_model_call(StubRequest([HumanMessage(content="hi")]), handler)
    assert len(attempts) == TRANSIENT_RETRIES + 1


@pytest.mark.asyncio
async def test_empty_generation_retries_once_then_succeeds():
    attempts = []
    flags = AgentRunFlags()

    async def handler(_request):
        attempts.append(1)
        if len(attempts) == 1:
            raise ValueError("No generation chunks were returned")
        return AIMessage(content="ok")

    response = await _middleware(flags).awrap_model_call(StubRequest([HumanMessage(content="hi")]), handler)

    assert response.content == "ok"
    assert flags.empty_generation_failure is False


@pytest.mark.asyncio
async def test_second_empty_generation_ends_with_controlled_message():
    flags = AgentRunFlags()

    async def handler(_request):
        raise ValueError("No generation chunks were returned")

    response = await _middleware(flags).awrap_model_call(StubRequest([HumanMessage(content="hi")]), handler)

    assert response.content == EMPTY_GENERATION_MESSAGE
    assert flags.empty_generation_failure is True
    assert flags.terminal() is True


@pytest.mark.asyncio
async def test_context_overflow_compacts_then_succeeds():
    seen_requests = []

    async def handler(request):
        seen_requests.append(request)
        if len(seen_requests) <= MAX_COMPACTION_LEVEL:
            raise LocalModelContextWindowExceeded(9_000, 8_000)
        return AIMessage(content="ok")

    middleware = _middleware()
    response = await middleware.awrap_model_call(StubRequest(_conversation_with_tool_results(4)), handler)

    assert response.content == "ok"
    assert middleware.compaction_level == MAX_COMPACTION_LEVEL
    assert _tool_contents(seen_requests[-1].messages)[-1] == "result-3"
    assert _tool_contents(seen_requests[-1].messages)[:3] == [COMPACTED_TOOL_RESULT] * 3


@pytest.mark.asyncio
async def test_context_overflow_after_max_compaction_stops_run():
    flags = AgentRunFlags()
    attempts = []

    async def handler(_request):
        attempts.append(1)
        raise LocalModelContextWindowExceeded(9_000, 8_000)

    middleware = ModelRecoveryMiddleware(flags, completed_model_calls=1, context_window_tokens=16_000, model_label="Local Qwen")
    middleware.backoff_base_seconds = 0
    response = await middleware.awrap_model_call(StubRequest(_conversation_with_tool_results(2)), handler)

    assert response.content.startswith("Stopped: this task needed more context than Local Qwen's 8,000-token context window holds (it needed about 9,000 tokens)")
    assert "2 tool step(s) completed" in response.content
    assert "raise its context window in Settings" in response.content
    assert flags.context_window_exceeded == {
        "actual_tokens": 9_000,
        "max_tokens": 8_000,
        "model": "Local Qwen",
        "completed_steps": 2,
        "compaction_attempts": MAX_COMPACTION_LEVEL,
        "message": response.content,
    }
    assert flags.terminal() is True
    assert len(attempts) == MAX_COMPACTION_LEVEL + 1


@pytest.mark.asyncio
async def test_context_overflow_without_counts_uses_the_configured_window():
    flags = AgentRunFlags()

    async def handler(_request):
        raise RuntimeError("This model's maximum context length exceeded")

    middleware = ModelRecoveryMiddleware(flags, completed_model_calls=1, context_window_tokens=16_384, model_label="")
    middleware.backoff_base_seconds = 0
    response = await middleware.awrap_model_call(StubRequest(_conversation_with_tool_results(1)), handler)

    assert "the selected model's 16,384-token context window holds," in response.content
    assert "it needed about" not in response.content
    assert flags.context_window_exceeded["max_tokens"] == 16_384
    assert flags.context_window_exceeded["actual_tokens"] is None


@pytest.mark.asyncio
async def test_unreachable_first_call_raises_fallback_signal(monkeypatch):
    monkeypatch.setattr(model_usage_service, "is_model_unreachable_error", lambda _error: True)
    original = RuntimeError("cannot connect")

    async def handler(_request):
        raise original

    with pytest.raises(ModelUnavailableBeforeFirstResponse) as raised:
        await _middleware(completed_model_calls=0).awrap_model_call(StubRequest([HumanMessage(content="hi")]), handler)
    assert raised.value.original_error is original


@pytest.mark.asyncio
async def test_unreachable_after_completed_call_reraises_original(monkeypatch):
    monkeypatch.setattr(model_usage_service, "is_model_unreachable_error", lambda _error: True)

    async def handler(_request):
        raise RuntimeError("cannot connect")

    with pytest.raises(RuntimeError, match="cannot connect"):
        await _middleware(completed_model_calls=1).awrap_model_call(StubRequest([HumanMessage(content="hi")]), handler)


@pytest.mark.asyncio
async def test_successful_call_counts_toward_fallback_eligibility(monkeypatch):
    monkeypatch.setattr(model_usage_service, "is_model_unreachable_error", lambda _error: True)
    middleware = _middleware(completed_model_calls=0)

    async def ok_handler(_request):
        return AIMessage(content="ok")

    async def failing_handler(_request):
        raise RuntimeError("cannot connect")

    await middleware.awrap_model_call(StubRequest([HumanMessage(content="hi")]), ok_handler)
    with pytest.raises(RuntimeError, match="cannot connect"):
        await middleware.awrap_model_call(StubRequest([HumanMessage(content="hi")]), failing_handler)


def _threaded_conversation(task_chars: int = 2_000):
    return [
        mark_turn_input(HumanMessage(content="Current request: first question")),
        AIMessage(content="", tool_calls=[{"name": "read_file", "args": {}, "id": "old", "type": "tool_call"}]),
        ToolMessage(content="old result", tool_call_id="old"),
        AIMessage(content="First answer."),
        mark_turn_input(HumanMessage(content="CONTEXT " + "x" * task_chars + "\n\nCurrent request: second question")),
        AIMessage(content="", tool_calls=[{"name": "read_file", "args": {}, "id": "new", "type": "tool_call"}]),
        ToolMessage(content="new result", tool_call_id="new"),
    ]


async def _ok(_request):
    return AIMessage(content="ok")


def test_thread_level_exists_only_with_earlier_turns():
    assert max_compaction_level(_threaded_conversation()) == THREAD_COMPACTION_LEVEL
    assert max_compaction_level(_conversation_with_tool_results(2)) == MAX_COMPACTION_LEVEL
    assert max_compaction_level([mark_turn_input(HumanMessage(content="only turn"))]) == MAX_COMPACTION_LEVEL


def test_level_two_trims_the_current_request_not_the_first_turn():
    original = _threaded_conversation(50_000)

    compacted = compact_messages(original, 2)

    assert compacted[0].content == "Current request: first question"
    assert len(compacted[4].content) < len(original[4].content)
    assert compacted[4].content.endswith("Current request: second question")


def test_level_three_condenses_earlier_turns_into_a_recap():
    compacted = compact_messages(_threaded_conversation(), THREAD_COMPACTION_LEVEL)

    assert compacted[0].content.startswith(RECAP_HEADER)
    assert "User: first question" in compacted[0].content
    assert "You: First answer." in compacted[0].content
    assert compacted[0].content.endswith("Current request: second question")
    assert is_turn_input(compacted[0])
    assert [type(message).__name__ for message in compacted[1:]] == ["AIMessage", "ToolMessage"]
    assert compacted[2].content == "new result"


@pytest.mark.asyncio
async def test_proactive_compaction_runs_before_the_first_call():
    seen = []

    async def handler(request):
        seen.append(request)
        return AIMessage(content="ok")

    middleware = ModelRecoveryMiddleware(AgentRunFlags(), completed_model_calls=1, prompt_budget_tokens=1_000)
    response = await middleware.awrap_model_call(StubRequest(_conversation_with_tool_results(4, task_chars=6_000)), handler)

    assert response.content == "ok"
    assert len(seen) == 1
    assert middleware.compaction_level == MAX_COMPACTION_LEVEL
    assert len(seen[0].messages[0].content) < 6_000


@pytest.mark.asyncio
async def test_prompt_within_budget_is_left_alone():
    middleware = ModelRecoveryMiddleware(AgentRunFlags(), completed_model_calls=1, prompt_budget_tokens=100_000)

    await middleware.awrap_model_call(StubRequest(_conversation_with_tool_results(4, task_chars=6_000)), _ok)

    assert middleware.compaction_level == 0


def test_compaction_level_two_leaves_the_request_alone_when_trimming_is_switched_off():
    compacted = compact_messages(
        _conversation_with_tool_results(3), 2, actual_tokens=9_000, max_tokens=8_000, trim_request=False
    )

    assert _tool_contents(compacted) == [COMPACTED_TOOL_RESULT, COMPACTED_TOOL_RESULT, "result-2"]
    assert compacted[0].content == "x" * 50_000


def test_trim_report_names_the_characters_removed_from_the_request():
    report: dict[str, int] = {}

    compacted = compact_messages(
        _conversation_with_tool_results(3), 2, actual_tokens=9_000, max_tokens=8_000, trim_report=report
    )

    assert report == {"request_chars_removed": 50_000 - len(compacted[0].content)}
    assert report["request_chars_removed"] > 0


def test_trim_report_stays_empty_when_nothing_was_trimmed():
    report: dict[str, int] = {}

    compact_messages(_conversation_with_tool_results(3), 1, trim_report=report)

    assert report == {}


def test_a_context_cut_note_is_not_terminal_and_is_returned_with_the_result():
    flags = AgentRunFlags(context_trimmed={"request_chars_removed": 4_000, "fixed_over_limit": False})

    assert flags.terminal() is False
    assert flags.as_result_fields() == {"context_trimmed": {"request_chars_removed": 4_000, "fixed_over_limit": False}}
    assert AgentRunFlags().as_result_fields() == {}


@pytest.mark.asyncio
async def test_request_is_left_untrimmed_when_the_system_prompt_alone_is_over_the_budget():
    seen = []

    async def handler(request):
        seen.append(request)
        return AIMessage(content="ok")

    flags = AgentRunFlags()
    middleware = ModelRecoveryMiddleware(flags, completed_model_calls=1, prompt_budget_tokens=1_000)
    request = StubRequestWithSystem(_conversation_with_tool_results(4, task_chars=6_000), "s" * 6_000)

    await middleware.awrap_model_call(request, handler)

    assert middleware.compaction_level == MAX_COMPACTION_LEVEL
    assert seen[0].messages[0].content == "x" * 6_000
    assert _tool_contents(seen[0].messages) == [COMPACTED_TOOL_RESULT] * 3 + ["result-3"]
    assert flags.context_trimmed is not None
    assert flags.context_trimmed["fixed_over_limit"] is True
    assert flags.context_trimmed["request_chars_removed"] == 0
    assert flags.context_trimmed["limit_tokens"] == 1_000
    assert flags.terminal() is False


@pytest.mark.asyncio
async def test_request_is_trimmed_and_the_cut_is_recorded_when_the_fixed_prompt_fits():
    seen = []

    async def handler(request):
        seen.append(request)
        return AIMessage(content="ok")

    flags = AgentRunFlags()
    middleware = ModelRecoveryMiddleware(flags, completed_model_calls=1, prompt_budget_tokens=1_000)
    request = StubRequestWithSystem(_conversation_with_tool_results(4, task_chars=6_000), "s" * 300)

    await middleware.awrap_model_call(request, handler)

    assert len(seen[0].messages[0].content) < 6_000
    assert flags.context_trimmed is not None
    assert flags.context_trimmed["fixed_over_limit"] is False
    assert flags.context_trimmed["request_chars_removed"] == 6_000 - len(seen[0].messages[0].content)


@pytest.mark.asyncio
async def test_no_context_cut_note_is_made_when_the_prompt_fits():
    flags = AgentRunFlags()
    middleware = ModelRecoveryMiddleware(flags, completed_model_calls=1, prompt_budget_tokens=100_000)

    await middleware.awrap_model_call(StubRequestWithSystem(_conversation_with_tool_results(4, task_chars=6_000), "s" * 300), _ok)

    assert flags.context_trimmed is None


@pytest.mark.asyncio
async def test_proactive_compaction_reaches_the_thread_level():
    seen = []

    async def handler(request):
        seen.append(request)
        return AIMessage(content="ok")

    middleware = ModelRecoveryMiddleware(AgentRunFlags(), completed_model_calls=1, prompt_budget_tokens=10)
    await middleware.awrap_model_call(StubRequest(_threaded_conversation()), handler)

    assert middleware.compaction_level == THREAD_COMPACTION_LEVEL
    assert seen[0].messages[0].content.startswith(RECAP_HEADER)


@pytest.mark.asyncio
async def test_overflow_on_a_thread_uses_three_levels_before_stopping():
    flags = AgentRunFlags()
    attempts = []

    async def handler(_request):
        attempts.append(1)
        raise LocalModelContextWindowExceeded(9_000, 8_000)

    response = await _middleware(flags).awrap_model_call(StubRequest(_threaded_conversation()), handler)

    assert len(attempts) == THREAD_COMPACTION_LEVEL + 1
    assert response.content.startswith("Stopped: this task needed more context than")
    assert flags.context_window_exceeded["compaction_attempts"] == THREAD_COMPACTION_LEVEL
    assert flags.terminal() is True


def _tool_message(call_id: str, text: str, name: str = "some_tool") -> ToolMessage:
    return ToolMessage(content=text, tool_call_id=call_id, name=name)


def test_apply_routine_elision_keeps_ids_and_replaces_only_listed_results():
    from api.services.agent_processing.lifecycle.execution_graph.agent_loop_model_recovery import (
        ELIDED_RESULT_HEAD_CHARS,
        apply_routine_elision,
    )

    big = "A" * 5000
    messages = [_tool_message("keep", big), _tool_message("drop", big)]

    out = apply_routine_elision(messages, {"drop"})

    assert out[0].content == big
    assert out[1].tool_call_id == "drop"
    assert out[1].name == "some_tool"
    assert out[1].content.startswith(f"[Earlier result trimmed: first {ELIDED_RESULT_HEAD_CHARS} characters follow]")
    assert "A" * ELIDED_RESULT_HEAD_CHARS in out[1].content
    assert f"[{5000 - ELIDED_RESULT_HEAD_CHARS} characters omitted; call the tool again if you need them.]" in out[1].content
    assert messages[1].content == big


def test_elision_candidates_protect_recent_results_loaders_and_questions():
    from api.services.agent_processing.lifecycle.execution_graph import agent_loop_model_recovery as module

    big = "B" * 5000
    messages = [
        _tool_message("loader", big, "load_tool_family"),
        _tool_message("question", big, "request_user_input"),
        _tool_message("old", big),
        *[_tool_message(f"recent-{n}", big) for n in range(module.ROUTINE_KEEP_RECENT_RESULTS)],
    ]

    ids = [message.tool_call_id for message in module._elision_candidates(messages, set())]

    assert ids == ["old"]


def test_routine_elision_fires_once_past_the_trigger_and_stays_frozen(monkeypatch):
    from api.services.agent_processing.lifecycle.execution_graph import agent_loop_model_recovery as module

    monkeypatch.setattr(module, "ROUTINE_COMPACTION_TRIGGER_TOKENS", 2_000)
    middleware = module.ModelRecoveryMiddleware(module.AgentRunFlags())
    big = "C" * 9000
    messages = [_tool_message(f"call-{n}", big) for n in range(10)]
    request = SimpleNamespace(messages=messages, tools=[], system_prompt="", system_message=None, override=lambda **kw: SimpleNamespace(**{**vars(request), **kw}))

    middleware._elide_routinely(request)
    first = set(middleware._elided_call_ids)
    middleware._elide_routinely(request)

    assert first == {f"call-{n}" for n in range(10 - module.ROUTINE_KEEP_RECENT_RESULTS)}
    assert middleware._elided_call_ids == first


def test_routine_elision_is_idle_below_the_trigger():
    from api.services.agent_processing.lifecycle.execution_graph import agent_loop_model_recovery as module

    middleware = module.ModelRecoveryMiddleware(module.AgentRunFlags())
    messages = [_tool_message(f"call-{n}", "short result " * 100) for n in range(10)]
    request = SimpleNamespace(messages=messages, tools=[], system_prompt="", system_message=None)

    middleware._elide_routinely(request)

    assert middleware._elided_call_ids == set()


def test_tool_result_log_fields_name_the_largest_results_the_model_just_read():
    messages = [
        HumanMessage(content="request"),
        AIMessage(content="", tool_calls=[{"name": "old_tool", "args": {}, "id": "old"}]),
        ToolMessage(content="x" * 500, tool_call_id="old", name="old_tool"),
        AIMessage(content="", tool_calls=[{"name": "small_tool", "args": {}, "id": "a"}, {"name": "big_tool", "args": {}, "id": "b"}]),
        ToolMessage(content="y" * 10, tool_call_id="a", name="small_tool"),
        ToolMessage(content="z" * 9000, tool_call_id="b", name="big_tool"),
    ]
    request = SimpleNamespace(messages=messages)

    assert tool_result_log_fields(request) == (
        "messages=6, tool_result_chars_in_history=9510, latest_tool_results=[big_tool=9000, small_tool=10]"
    )


def test_tool_result_log_fields_handle_a_request_with_no_tool_results():
    assert tool_result_log_fields(SimpleNamespace(messages=[HumanMessage(content="request")])) == (
        "messages=1, tool_result_chars_in_history=0, latest_tool_results=[-]"
    )
    assert tool_result_log_fields(SimpleNamespace()) == (
        "messages=0, tool_result_chars_in_history=0, latest_tool_results=[-]"
    )


def _refused_reply(stop_reason="refusal"):
    return AIMessage(content="", response_metadata={"stop_reason": stop_reason})


def _thread_with_a_prior_turn():
    return [
        HumanMessage(content="earlier request"),
        AIMessage(content="earlier answer"),
        mark_turn_input(HumanMessage(content="Try now")),
    ]


@pytest.mark.asyncio
async def test_an_empty_reply_is_retried_with_the_earlier_turns_condensed_and_can_then_succeed():
    seen_requests = []
    flags = AgentRunFlags()

    async def handler(request):
        seen_requests.append(request)
        return _refused_reply() if len(seen_requests) == 1 else AIMessage(content="ok")

    response = await _middleware(flags).awrap_model_call(StubRequest(_thread_with_a_prior_turn()), handler)

    assert response.content == "ok"
    assert len(seen_requests) == 2
    assert len(seen_requests[0].messages) == 3
    assert len(seen_requests[1].messages) == 1 and is_turn_input(seen_requests[1].messages[0])
    assert flags.model_declined is None and flags.terminal() is False


@pytest.mark.asyncio
async def test_a_reply_that_stays_empty_ends_with_the_providers_stop_reason_and_a_terminal_flag():
    attempts = []
    flags = AgentRunFlags()

    async def handler(_request):
        attempts.append(1)
        return _refused_reply("refusal")

    response = await _middleware(flags).awrap_model_call(StubRequest(_thread_with_a_prior_turn()), handler)

    assert len(attempts) == 3
    assert "stop reason: refusal" in response.content
    assert "not a limit on Basil's tools" in response.content
    assert flags.model_declined["stop_reason"] == "refusal"
    assert flags.terminal() is True
    assert flags.as_result_fields()["model_declined"]["stop_reason"] == "refusal"


@pytest.mark.asyncio
async def test_a_run_that_opts_out_accepts_an_empty_reply_without_retrying_it():
    attempts = []
    flags = AgentRunFlags()

    async def handler(_request):
        attempts.append(1)
        return _refused_reply("refusal")

    middleware = ModelRecoveryMiddleware(flags, empty_reply_is_failure=False)
    response = await middleware.awrap_model_call(StubRequest(_thread_with_a_prior_turn()), handler)

    assert len(attempts) == 1
    assert response.content == ""
    assert flags.model_declined is None and flags.terminal() is False


@pytest.mark.asyncio
async def test_an_empty_text_reply_that_calls_a_tool_is_not_treated_as_empty():
    attempts = []
    flags = AgentRunFlags()
    tool_call = {"name": "shell_service_execute_command", "args": {}, "id": "call-1", "type": "tool_call"}

    async def handler(_request):
        attempts.append(1)
        return AIMessage(content="", tool_calls=[tool_call])

    response = await _middleware(flags).awrap_model_call(StubRequest(_thread_with_a_prior_turn()), handler)

    assert len(attempts) == 1
    assert response.tool_calls and flags.model_declined is None


@pytest.mark.asyncio
async def test_the_retry_after_an_empty_reply_leaves_the_users_request_whole_and_reports_no_trim():
    seen_requests = []
    flags = AgentRunFlags()
    messages = _thread_with_a_prior_turn()
    messages[-1] = mark_turn_input(HumanMessage(content="Try now " + "x" * 20_000))

    async def handler(request):
        seen_requests.append(request)
        return _refused_reply() if len(seen_requests) == 1 else AIMessage(content="ok")

    await _middleware(flags).awrap_model_call(StubRequest(messages), handler)

    assert "x" * 20_000 in seen_requests[1].messages[0].content
    assert flags.context_trimmed is None
