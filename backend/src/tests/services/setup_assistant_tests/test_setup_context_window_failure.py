"""A setup turn that cannot fit its context window ends in plain guidance that steers to a route that works."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from langchain_core.messages import AIMessage

import api.main  # noqa: F401  (loads the route and service modules in their supported order)
from api.core.models.reasoning.local_model_failure import LocalModelDecodeError, LocalModelFailureKind
from api.routes.setup_assistant.models import (
    SetupAgentEventKind,
    SetupAgentModelAccess,
    SetupAgentModelAccessMode,
    SetupAgentRequest,
    SetupAssistantPhase,
)
from api.services.setup_assistant.agent_graph.setup_agent_errors import (
    SetupContextWindowExceeded,
    SetupRunFlags,
    setup_error_payload,
)
from api.services.setup_assistant.agent_graph.setup_agent_runtime import SetupAgentRuntime

DETAILS = {
    "actual_tokens": 41_200,
    "max_tokens": 37_900,
    "model": "Qwen3.5 9B",
    "completed_steps": 2,
    "compaction_attempts": 3,
    "message": "Stopped: this task needed more context than Qwen3.5 9B's 37,900-token context window holds.",
}


def _request() -> SetupAgentRequest:
    return SetupAgentRequest(
        latest_message="hello",
        phase=SetupAssistantPhase.agent_synthesis,
        setup_agent_model_access=SetupAgentModelAccess(mode=SetupAgentModelAccessMode.local, resolved=True),
    )


def test_a_local_model_gets_plain_guidance_with_the_cloud_route_first(monkeypatch):
    monkeypatch.setattr("config.api_keys.has_user_key", lambda provider: False)

    payload = setup_error_payload(SetupContextWindowExceeded(DETAILS, model_is_local=True), run_id="run-1")
    failure = payload["local_model_failure"]

    assert payload["run_id"] == "run-1"
    assert payload["message"] == failure["message"]
    assert failure["type"] == "local_model_failure"
    assert failure["kind"] == LocalModelFailureKind.CONTEXT_FULL.value
    assert [action["id"] for action in failure["actions"]] == ["cloud_or_key", "smaller_model", "retry", "show_logs", "report"]
    assert "Qwen3.5 9B does not have enough working memory on this Mac" in failure["message"]
    assert "Basil Cloud or your own API key" in failure["message"]
    assert "token" not in failure["message"].lower()
    assert "37900" in failure["detail"] and "41200" in failure["detail"]


def test_a_saved_provider_key_is_named_as_ready_to_use(monkeypatch):
    monkeypatch.setattr("config.api_keys.has_user_key", lambda provider: provider == "openai")

    failure = setup_error_payload(SetupContextWindowExceeded(DETAILS, model_is_local=True))["local_model_failure"]

    assert "Your saved OpenAI key is ready to use." in failure["message"]


def test_a_cloud_model_is_not_told_to_switch_to_the_cloud():
    failure = setup_error_payload(SetupContextWindowExceeded(DETAILS, model_is_local=False))["local_model_failure"]

    assert "Basil Cloud" not in failure["message"]
    assert "larger context window" in failure["message"]
    assert [action["id"] for action in failure["actions"]] == ["retry", "show_logs", "report"]


def test_missing_numbers_still_give_a_readable_message():
    payload = setup_error_payload(SetupContextWindowExceeded({"message": "x"}, model_is_local=True))

    assert payload["local_model_failure"]["message"].startswith("The selected model does not have enough working memory")
    assert "unknown" in payload["local_model_failure"]["detail"]


def test_other_failures_keep_their_existing_payloads():
    decode_error = LocalModelDecodeError(code=-3, kind=LocalModelFailureKind.MEMORY, model_name="Qwen", n_ctx=8192)

    assert setup_error_payload(RuntimeError("boom"), run_id="r") == {"message": "boom", "run_id": "r"}
    assert setup_error_payload(decode_error)["local_model_failure"]["kind"] == "memory"


@pytest.mark.asyncio
async def test_a_turn_that_overflows_its_window_ends_in_the_plain_error_not_in_the_stop_message(monkeypatch):
    runtime = SetupAgentRuntime()

    async def fake_build_agent(*_args, run_flags=None, **_kwargs):
        run_flags.model_is_local = True
        run_flags.context_window_exceeded = dict(DETAILS)
        return SimpleNamespace(ainvoke=AsyncMock(return_value={"messages": [AIMessage(content=DETAILS["message"])]}))

    monkeypatch.setattr(runtime, "_build_setup_agent", fake_build_agent)
    monkeypatch.setattr(runtime, "_build_setup_turn_input", lambda _request: "input")
    monkeypatch.setattr(runtime, "_build_setup_chat_history", lambda _request: [])

    events = [event async for event in runtime.respond_stream(_request())]

    kinds = [event.kind for event in events]
    error = next(event for event in events if event.kind == SetupAgentEventKind.error)
    assert SetupAgentEventKind.message_completed not in kinds
    assert error.payload["local_model_failure"]["kind"] == "context_full"
    assert error.payload["local_model_failure"]["actions"][0]["id"] == "cloud_or_key"
    assert "Stopped:" not in error.payload["message"]


@pytest.mark.asyncio
async def test_a_turn_that_fits_streams_its_reply_as_before(monkeypatch):
    runtime = SetupAgentRuntime()

    async def fake_build_agent(*_args, run_flags=None, **_kwargs):
        return SimpleNamespace(ainvoke=AsyncMock(return_value={"messages": [AIMessage(content="All good.")]}))

    monkeypatch.setattr(runtime, "_build_setup_agent", fake_build_agent)
    monkeypatch.setattr(runtime, "_build_setup_turn_input", lambda _request: "input")
    monkeypatch.setattr(runtime, "_build_setup_chat_history", lambda _request: [])

    events = [event async for event in runtime.respond_stream(_request())]

    assert SetupAgentEventKind.error not in [event.kind for event in events]
    assert next(event for event in events if event.kind == SetupAgentEventKind.message_completed).payload["content"] == "All good."


def test_the_setup_flags_default_to_a_non_local_model_with_no_overflow():
    flags = SetupRunFlags()

    assert flags.model_is_local is False
    assert flags.context_window_exceeded is None
    assert flags.terminal() is False
