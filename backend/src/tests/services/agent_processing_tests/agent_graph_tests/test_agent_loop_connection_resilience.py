"""Tests for tighter cloud timeouts, inner-loop stream silence watchdog, call-1 fallback wait, and live connection interventions."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any, List

import httpx
import pytest
from langchain_core.messages import AIMessage, HumanMessage

from api.core.models.reasoning.streaming_contract import StreamEvent, StreamTerminalMetadata
from api.routes.agent_tasks import history_routes, run_control_routes
from api.services.agent_processing.lifecycle.execution_graph import (
    agent_executor_factory,
    agent_result_synthesis,
)
from api.services.agent_processing.lifecycle.execution_graph.agent_execution_core import (
    ModelUnavailableBeforeFirstResponse,
)
from api.services.agent_processing.lifecycle.execution_graph.agent_loop_connection import (
    ConnectionLostPause,
    ConnectionWait,
    FIRST_CALL_CONNECTION_WAIT_SECONDS,
    is_connectivity_error,
)
from api.services.agent_processing.lifecycle.execution_graph.agent_loop_model_recovery import (
    AgentRunFlags,
    ModelRecoveryMiddleware,
)
from api.services.agent_processing.lifecycle.execution_graph.model_error_policy import (
    TRANSIENT,
    classify_model_error,
)
from api.services.agent_processing.lifecycle.execution_graph.provider_stream_watchdog import (
    ProviderStreamIdleTimeout,
)
from api.services.agent_processing.lifecycle.runtime import connection_status_events
from api.services.agent_processing.shared import agent_run_control


class FakeClock:
    def __init__(self) -> None:
        self.mono = 1000.0
        self.epoch = 1_750_000_000.0
        self.sleeps: List[float] = []

    def monotonic(self) -> float:
        return self.mono

    def wall(self) -> float:
        return self.epoch

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.mono += seconds
        self.epoch += seconds


def _request():
    return SimpleNamespace(
        messages=[HumanMessage(content="Do the task")],
        system_prompt="You are Basil.",
        system_message=None,
        tools=[],
        model=None,
        override=lambda **kwargs: SimpleNamespace(
            messages=kwargs.get("messages", []),
            system_prompt="You are Basil.",
            system_message=None,
            tools=[],
            model=None,
        ),
    )


@pytest.fixture(autouse=True)
def _clean_registries():
    connection_status_events._active_states.clear()
    connection_status_events._controls.clear()
    agent_run_control._controls.clear()
    yield
    connection_status_events._active_states.clear()
    connection_status_events._controls.clear()
    agent_run_control._controls.clear()


def test_provider_stream_idle_timeout_is_classified_as_transient_and_connectivity():
    err = ProviderStreamIdleTimeout(60.0)
    assert classify_model_error(err).kind == TRANSIENT
    assert is_connectivity_error(err) is True


@pytest.mark.asyncio
async def test_watchdog_aborts_silent_stream_and_routes_into_connection_wait():
    clock = FakeClock()
    published: List[connection_status_events.ActiveConnectionState] = []
    cleared: List[str] = []

    async def on_update(state: connection_status_events.ActiveConnectionState) -> None:
        published.append(state)

    async def on_clear(task_id: str | None) -> None:
        if task_id:
            cleared.append(task_id)

    conn = ConnectionWait(
        agent_task_id="task-watchdog",
        model_label="Claude Sonnet 5.5",
        control=connection_status_events.ConnectionControl(),
        status_update=on_update,
        status_clear=on_clear,
        monotonic=clock.monotonic,
        wall_clock=clock.wall,
        sleep=clock.sleep,
    )
    middleware = ModelRecoveryMiddleware(
        AgentRunFlags(),
        completed_model_calls=2,
        model_label="Claude Sonnet 5.5",
        connection=conn,
        pause_when_connection_lost=True,
        stream_silence_notice_seconds=0.04,
        stream_idle_timeout_seconds=0.12,
    )

    calls = 0

    async def handler(_req):
        nonlocal calls
        calls += 1
        if calls == 1:
            await asyncio.sleep(5.0)
        return AIMessage(content="Recovered after silent drop")

    result = await middleware.awrap_model_call(_request(), handler)

    assert calls == 2
    assert isinstance(result, AIMessage) and result.content == "Recovered after silent drop"
    assert any(state.state == "waiting_for_model" for state in published)
    assert any(state.state == "reconnecting" for state in published)
    assert "task-watchdog" in cleared


@pytest.mark.asyncio
async def test_watchdog_resets_when_stream_activity_advances():
    latest_chunk = [asyncio.get_running_loop().time()]

    middleware = ModelRecoveryMiddleware(
        AgentRunFlags(),
        completed_model_calls=1,
        model_label="Claude Sonnet 5.5",
        stream_activity=lambda: latest_chunk[0],
        stream_silence_notice_seconds=0.15,
        stream_idle_timeout_seconds=0.2,
    )

    async def handler(_req):
        import time

        for _ in range(4):
            await asyncio.sleep(0.06)
            latest_chunk[0] = time.monotonic()
        return AIMessage(content="Streamed continuously")

    result = await middleware.awrap_model_call(_request(), handler)
    assert result.content == "Streamed continuously"


@pytest.mark.asyncio
async def test_user_can_pause_immediately_during_silent_model_call():
    control = connection_status_events.ConnectionControl()
    conn = ConnectionWait(
        agent_task_id="task-pause-stall",
        model_label="Claude Sonnet 5.5",
        control=control,
    )
    middleware = ModelRecoveryMiddleware(
        AgentRunFlags(),
        completed_model_calls=3,
        model_label="Claude Sonnet 5.5",
        connection=conn,
        pause_when_connection_lost=True,
        stream_silence_notice_seconds=0.03,
        stream_idle_timeout_seconds=5.0,
    )

    async def handler(_req):
        await asyncio.sleep(5.0)
        return AIMessage(content="never")

    async def trigger_pause():
        for _ in range(50):
            if control.is_interruptible():
                assert control.trigger("pause_now") is True
                return
            await asyncio.sleep(0.02)
        pytest.fail("ConnectionControl never became interruptible")

    pauser = asyncio.create_task(trigger_pause())
    with pytest.raises(ConnectionLostPause) as paused:
        await middleware.awrap_model_call(_request(), handler)
    await pauser
    assert paused.value.model_label == "Claude Sonnet 5.5"


@pytest.mark.asyncio
async def test_first_call_with_fallback_waits_30s_and_recovers_if_network_returns():
    clock = FakeClock()
    notices: List[tuple[str, str]] = []
    published: List[connection_status_events.ActiveConnectionState] = []

    async def notify(lifecycle: str, title: str) -> None:
        notices.append((lifecycle, title))

    async def on_update(state: connection_status_events.ActiveConnectionState) -> None:
        published.append(state)

    conn = ConnectionWait(
        notify=notify,
        agent_task_id="task-first-recover",
        model_label="Claude Sonnet 5.5",
        status_update=on_update,
        monotonic=clock.monotonic,
        wall_clock=clock.wall,
        sleep=clock.sleep,
    )
    middleware = ModelRecoveryMiddleware(
        AgentRunFlags(),
        completed_model_calls=0,
        model_label="Claude Sonnet 5.5",
        connection=conn,
        pause_when_connection_lost=True,
        first_call_connection_wait_seconds=FIRST_CALL_CONNECTION_WAIT_SECONDS,
        fallback_model_label="Qwen 3 30B",
    )

    attempts = 0

    async def handler(_req):
        nonlocal attempts
        attempts += 1
        if attempts <= 2:
            raise ConnectionError("Network unreachable")
        return AIMessage(content="Back online")

    result = await middleware.awrap_model_call(_request(), handler)

    assert result.content == "Back online"
    assert attempts == 3
    assert any("Qwen 3 30B" in title and "30s" in title for _state, title in notices)
    assert any(state.fallback_model_label == "Qwen 3 30B" for state in published)


@pytest.mark.asyncio
async def test_first_call_with_fallback_switches_after_30s_exhaustion():
    clock = FakeClock()
    conn = ConnectionWait(
        agent_task_id="task-first-expire",
        model_label="Claude Sonnet 5.5",
        monotonic=clock.monotonic,
        wall_clock=clock.wall,
        sleep=clock.sleep,
    )
    middleware = ModelRecoveryMiddleware(
        AgentRunFlags(),
        completed_model_calls=0,
        model_label="Claude Sonnet 5.5",
        connection=conn,
        pause_when_connection_lost=True,
        first_call_connection_wait_seconds=FIRST_CALL_CONNECTION_WAIT_SECONDS,
        fallback_model_label="Qwen 3 30B",
    )

    async def handler(_req):
        raise ConnectionError("Network unreachable")

    with pytest.raises(ModelUnavailableBeforeFirstResponse):
        await middleware.awrap_model_call(_request(), handler)

    assert sum(clock.sleeps) == pytest.approx(FIRST_CALL_CONNECTION_WAIT_SECONDS)


@pytest.mark.asyncio
async def test_first_call_switch_now_and_dont_switch_pause_actions():
    control_switch = connection_status_events.ConnectionControl()
    conn_switch = ConnectionWait(
        agent_task_id="task-switch-now",
        model_label="Claude Sonnet 5.5",
        control=control_switch,
    )
    mw_switch = ModelRecoveryMiddleware(
        AgentRunFlags(),
        completed_model_calls=0,
        model_label="Claude Sonnet 5.5",
        connection=conn_switch,
        pause_when_connection_lost=True,
        first_call_connection_wait_seconds=30.0,
        fallback_model_label="Qwen 3 30B",
    )

    async def failing_handler(_req):
        raise ConnectionError("Offline")

    async def fire(ctrl: connection_status_events.ConnectionControl, action: connection_status_events.ConnectionAction):
        for _ in range(50):
            if ctrl.is_interruptible():
                assert ctrl.trigger(action) is True
                return
            await asyncio.sleep(0.01)
        pytest.fail(f"Control never became interruptible for {action}")

    t1 = asyncio.create_task(fire(control_switch, "switch_fallback_now"))
    with pytest.raises(ModelUnavailableBeforeFirstResponse):
        await mw_switch.awrap_model_call(_request(), failing_handler)
    await t1

    control_pause = connection_status_events.ConnectionControl()
    conn_pause = ConnectionWait(
        agent_task_id="task-dont-switch",
        model_label="Claude Sonnet 5.5",
        control=control_pause,
    )
    mw_pause = ModelRecoveryMiddleware(
        AgentRunFlags(),
        completed_model_calls=0,
        model_label="Claude Sonnet 5.5",
        connection=conn_pause,
        pause_when_connection_lost=True,
        first_call_connection_wait_seconds=30.0,
        fallback_model_label="Qwen 3 30B",
    )
    t2 = asyncio.create_task(fire(control_pause, "dont_switch_pause"))
    with pytest.raises(ConnectionLostPause):
        await mw_pause.awrap_model_call(_request(), failing_handler)
    await t2


@pytest.mark.asyncio
async def test_first_call_without_fallback_pauses_after_30s():
    clock = FakeClock()
    conn = ConnectionWait(
        agent_task_id="task-no-fallback",
        model_label="Claude Sonnet 5.5",
        monotonic=clock.monotonic,
        wall_clock=clock.wall,
        sleep=clock.sleep,
    )
    middleware = ModelRecoveryMiddleware(
        AgentRunFlags(),
        completed_model_calls=0,
        model_label="Claude Sonnet 5.5",
        connection=conn,
        pause_when_connection_lost=True,
        first_call_connection_wait_seconds=30.0,
        fallback_model_label=None,
    )

    async def handler(_req):
        raise ConnectionError("Offline")

    with pytest.raises(ConnectionLostPause):
        await middleware.awrap_model_call(_request(), handler)

    assert sum(clock.sleeps) == pytest.approx(30.0)


@pytest.mark.asyncio
async def test_connection_states_route_and_connection_action_route(monkeypatch):
    import time

    now_ms = int(time.time() * 1000)
    state = connection_status_events.ActiveConnectionState(
        agent_task_id="task-route-1",
        state="reconnecting",
        model_label="Claude Sonnet 5.5",
        started_at_epoch_ms=now_ms,
        attempt=2,
        next_retry_at_epoch_ms=now_ms + 8_000,
        deadline_at_epoch_ms=now_ms + 30_000,
        fallback_model_label="Qwen 3 30B",
        reason="Connection error.",
    )
    await connection_status_events.notify_connection_state_updated(state)
    listed = await history_routes.get_active_connection_states()
    assert len(listed.states) == 1
    assert listed.states[0].agent_task_id == "task-route-1"
    assert listed.states[0].fallback_model_label == "Qwen 3 30B"

    ctrl = connection_status_events.register_connection_control("task-route-1")
    ctrl.set_interruptible(True)

    async def fake_get_task(_task_id: str):
        return SimpleNamespace(status="processing", root_task_id="task-route-1")

    monkeypatch.setattr(run_control_routes, "_get_agent_task_or_raise", fake_get_task)
    fake_request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(agent_task_submission_service=object())))

    response = await run_control_routes.connection_action_session(
        "task-route-1",
        fake_request,
        run_control_routes.ConnectionActionRequest(action="retry_now"),
    )
    assert response.success is True
    assert response.status == "retry_now"
    assert ctrl.consume_action() == "retry_now"

    # Pause route also wakes an interruptible ConnectionControl immediately.
    run_ctrl = agent_run_control.run_control_for("task-route-1")
    run_ctrl.attach()
    pause_resp = await run_control_routes.pause_session("task-route-1", fake_request)
    assert pause_resp.success is True
    assert ctrl.consume_action() == "pause_now"

    await connection_status_events.notify_connection_state_cleared("task-route-1")
    listed_after = await history_routes.get_active_connection_states()
    assert listed_after.states == []


def test_direct_cloud_models_use_tight_timeouts_and_zero_sdk_retries():
    openai_model = SimpleNamespace(
        api_key="sk-test",
        model_name="gpt-4o",
        temperature=0.2,
        get_metadata=lambda: SimpleNamespace(source="openai"),
    )
    anthropic_model = SimpleNamespace(
        api_key="sk-ant-test",
        model_name="claude-sonnet-4-5",
        temperature=0.2,
        get_metadata=lambda: SimpleNamespace(source="anthropic"),
    )

    openai_llm = agent_executor_factory.create_langchain_llm_from_model(openai_model)
    anthropic_llm = agent_executor_factory.create_langchain_llm_from_model(anthropic_model)

    assert openai_llm.max_retries == 0
    assert isinstance(openai_llm.request_timeout, httpx.Timeout)
    assert openai_llm.request_timeout.connect == pytest.approx(15.0)
    assert openai_llm.request_timeout.read == pytest.approx(60.0)
    assert openai_llm.stream_chunk_timeout == pytest.approx(60.0)

    assert anthropic_llm.max_retries == 0
    assert anthropic_llm.default_request_timeout == pytest.approx(60.0)


@pytest.mark.asyncio
async def test_synthesis_retries_briefly_on_pre_token_connectivity_error(monkeypatch):
    clock = FakeClock()
    monkeypatch.setattr(
        agent_result_synthesis,
        "ConnectionWait",
        lambda **kwargs: ConnectionWait(
            monotonic=clock.monotonic,
            wall_clock=clock.wall,
            sleep=clock.sleep,
            **kwargs,
        ),
    )

    attempts = 0

    class FlakySynthesisModel:
        model_name = "claude-sonnet-5-5"
        stream_idle_timeout_seconds = 60.0

        async def stream_chat_completion(self, _messages, _budget):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise ConnectionError("Temporary drop")
            yield StreamEvent(text="Final answer.")
            yield StreamEvent(is_terminal=True, terminal=StreamTerminalMetadata(reason="stop"))

    class DummyNotifier:
        agent_task_id = "task-syn"

        async def send_agent_result_streaming_chunk(self, **_kwargs):
            return None

        async def send_progress_update(self, **_kwargs):
            return None

    result = await agent_result_synthesis.stream_synthesized_final_answer(
        llm_model=FlakySynthesisModel(),
        messages=[{"role": "user", "content": "Summarize"}],
        stream_notifier=DummyNotifier(),
    )

    assert attempts == 2
    assert result.text == "Final answer."
    assert len(clock.sleeps) == 1


def test_direct_cloud_models_wrap_async_httpx_transports_for_stream_activity():
    openai_model = SimpleNamespace(
        api_key="sk-test",
        model_name="gpt-4o",
        temperature=0.2,
        get_metadata=lambda: SimpleNamespace(source="openai"),
    )
    anthropic_model = SimpleNamespace(
        api_key="sk-ant-test",
        model_name="claude-sonnet-5-5",
        temperature=0.2,
        get_metadata=lambda: SimpleNamespace(source="anthropic"),
    )

    openai_llm = agent_executor_factory.create_langchain_llm_from_model(openai_model)
    anthropic_llm = agent_executor_factory.create_langchain_llm_from_model(anthropic_model)

    assert getattr(anthropic_llm._async_client._client._transport, "_basil_activity_wrapped", False) is True
    assert getattr(openai_llm.root_async_client._client._transport, "_basil_activity_wrapped", False) is True


@pytest.mark.asyncio
async def test_anthropic_sse_ping_keepalives_prevent_false_watchdog_timeout_while_silence_aborts():
    import time
    from api.services.agent_processing.lifecycle.execution_graph.agent_loop_runner import (
        _ModelStreamActivityCallback,
    )
    from api.services.agent_processing.lifecycle.execution_graph.provider_stream_watchdog import (
        bind_stream_activity_recorder,
        install_async_httpx_stream_activity_tracking,
    )

    # Case A: SSE ping keepalives arrive every 50ms over 300ms with zero on_llm_new_token calls (> 180ms idle limit).
    async def _pinging_handler(request: httpx.Request) -> httpx.Response:
        async def _body():
            for _ in range(6):
                await asyncio.sleep(0.05)
                yield b'event: ping\ndata: {"type": "ping"}\n\n'
            yield b'event: message_stop\ndata: {"type": "message_stop"}\n\n'

        return httpx.Response(200, stream=_body(), request=request)

    activity = _ModelStreamActivityCallback()
    middleware = ModelRecoveryMiddleware(
        AgentRunFlags(),
        completed_model_calls=1,
        stream_activity=activity.last_activity,
        stream_idle_timeout_seconds=0.18,
        stream_silence_notice_seconds=10.0,
    )

    async with httpx.AsyncClient(transport=httpx.MockTransport(_pinging_handler)) as client:
        install_async_httpx_stream_activity_tracking(client)

        async def _pinging_model_call(_req: Any) -> AIMessage:
            chunks: List[str] = []
            async with client.stream("POST", "https://api.anthropic.com/v1/messages") as resp:
                async for line in resp.aiter_lines():
                    if line:
                        chunks.append(line)
            return AIMessage(content=f"ok:{len(chunks)}")

        with bind_stream_activity_recorder(activity.touch):
            result = await middleware._call_with_watchdog(_request(), _pinging_model_call)

    assert isinstance(result, AIMessage)
    assert result.content.startswith("ok:")

    # Case B: Genuine socket silence (no bytes at all) still aborts with ProviderStreamIdleTimeout.
    async def _stalled_handler(request: httpx.Request) -> httpx.Response:
        async def _body():
            yield b'event: message_start\ndata: {"type": "message_start"}\n\n'
            await asyncio.sleep(2.0)

        return httpx.Response(200, stream=_body(), request=request)

    stalled_activity = _ModelStreamActivityCallback()
    stalled_middleware = ModelRecoveryMiddleware(
        AgentRunFlags(),
        completed_model_calls=1,
        stream_activity=stalled_activity.last_activity,
        stream_idle_timeout_seconds=0.18,
        stream_silence_notice_seconds=10.0,
    )

    async with httpx.AsyncClient(transport=httpx.MockTransport(_stalled_handler)) as client:
        install_async_httpx_stream_activity_tracking(client)

        async def _stalled_model_call(_req: Any) -> AIMessage:
            async with client.stream("POST", "https://api.anthropic.com/v1/messages") as resp:
                async for _ in resp.aiter_lines():
                    pass
            return AIMessage(content="unreachable")

        started = time.monotonic()
        with bind_stream_activity_recorder(stalled_activity.touch):
            with pytest.raises(ProviderStreamIdleTimeout):
                await stalled_middleware._call_with_watchdog(_request(), _stalled_model_call)
        assert time.monotonic() - started < 1.0


@pytest.mark.asyncio
async def test_httpx2_transport_wrapper_records_raw_stream_activity():
    import httpx2
    from api.services.agent_processing.lifecycle.execution_graph.provider_stream_watchdog import (
        bind_stream_activity_recorder,
        install_async_httpx_stream_activity_tracking,
    )

    hits = 0

    def _record() -> None:
        nonlocal hits
        hits += 1

    async def _handler(request: Any) -> Any:
        async def _body():
            yield b'event: response.in_progress\ndata: {"type": "response.in_progress"}\n\n'
            yield b'event: response.completed\ndata: {"type": "response.completed"}\n\n'

        return httpx2.Response(200, stream=_body(), request=request)

    async with httpx2.AsyncClient(transport=httpx2.MockTransport(_handler)) as client:
        install_async_httpx_stream_activity_tracking(client)
        lines: List[str] = []
        with bind_stream_activity_recorder(_record):
            async with client.stream("POST", "https://api.openai.com/v1/responses") as resp:
                async for line in resp.aiter_lines():
                    lines.append(line)

    assert hits >= 3  # response headers + both byte chunks
    assert any("response.in_progress" in line for line in lines)


@pytest.mark.asyncio
async def test_auth_proxy_stream_records_activity_for_keepalive_comments_and_tool_call_deltas():
    from api.services.agent_processing.lifecycle.execution_graph.auth_proxy_stream import (
        consume_auth_proxy_stream,
    )
    from api.services.agent_processing.lifecycle.execution_graph.provider_stream_watchdog import (
        bind_stream_activity_recorder,
    )

    hits = 0

    def _record() -> None:
        nonlocal hits
        hits += 1

    async def _sse_lines():
        yield ": OPENROUTER PROCESSING"
        yield ": OPENROUTER PROCESSING"
        yield 'data: {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "call_1", "function": {"name": "write_file", "arguments": "{\\"path\\": "}}]}}]}'
        yield 'data: {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": "\\"index.html\\"}"}}]}}]}'
        yield "data: [DONE]"

    content_deltas: List[str] = []

    async def _on_content(delta: str) -> None:
        content_deltas.append(delta)

    with bind_stream_activity_recorder(_record):
        acc = await consume_auth_proxy_stream(_sse_lines(), _on_content)

    assert content_deltas == []
    assert hits == 5
    assert acc.merged_tool_calls()[0]["function"]["name"] == "write_file"


@pytest.mark.asyncio
async def test_openai_compatible_stream_records_activity_for_tool_call_only_chunks():
    from api.services.agent_processing.lifecycle.execution_graph.openai_compatible_langchain_adapter import (
        OpenAICompatibleLangChainAdapter,
    )
    from api.services.agent_processing.lifecycle.execution_graph.provider_stream_watchdog import (
        bind_stream_activity_recorder,
    )

    hits = 0

    def _record() -> None:
        nonlocal hits
        hits += 1

    async def _chunks():
        yield {
            "choices": [
                {
                    "delta": {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": "call_1",
                                "function": {"name": "write_file", "arguments": '{"path": "index.html"}'},
                            }
                        ]
                    }
                }
            ]
        }

    adapter = OpenAICompatibleLangChainAdapter(
        model_name="custom-cloud",
        model_identifier="qwen-cloud",
        base_url="https://example.test/v1",
    )
    adapter._client = SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=lambda **_kwargs: _chunks()))
    )

    with bind_stream_activity_recorder(_record):
        content, tool_calls = await adapter._consume_stream({"model": "qwen-cloud", "messages": [], "stream": True}, None)

    assert content == ""
    assert len(tool_calls) == 1
    assert hits == 1
