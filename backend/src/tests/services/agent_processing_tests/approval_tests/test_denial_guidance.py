"""Words typed with a declined approval reach the agent that asked, whichever tool asked."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from api.services.agent_processing.shared.agent_runtime_context import (
    reset_current_agent_context,
    set_current_agent_context,
)
from api.services.agent_processing.tools.external_services.external_catalog import (
    actions as external_catalog_actions,
)
from api.services.agent_processing.tools.safety.denial_guidance import (
    DENIAL_GUIDANCE_PREFIX,
    append_denial_guidance,
    format_denial_guidance,
    remember_denial_guidance,
    take_denial_guidance,
)
from api.services.agent_processing.tools.safety.execution_approval_service import ExecutionApprovalService
from api.services.agent_processing.tools.safety.interactive_approval import InteractiveApprovalManager
from api.services.agent_processing.tools.safety.models import ExecutionApprovalDecision

REPLACEMENT_TEXT = "Hey Ari, I've been working on different ways to get the actual docs for the past two days."


@pytest.fixture(autouse=True)
def _clean_guidance():
    take_denial_guidance()
    yield
    take_denial_guidance()


def test_guidance_is_a_sentence_naming_what_the_person_wrote():
    assert format_denial_guidance(f"  {REPLACEMENT_TEXT}  ") == f"{DENIAL_GUIDANCE_PREFIX} {REPLACEMENT_TEXT}"


@pytest.mark.parametrize(("typed", "sentence_end"), [("send it", "send it."), ("send it.", "send it."), ("send it!", "send it!"), ("is this ok?", "is this ok?")])
def test_guidance_always_ends_with_terminal_punctuation(typed, sentence_end):
    assert format_denial_guidance(typed) == f"{DENIAL_GUIDANCE_PREFIX} {sentence_end}"


@pytest.mark.parametrize("nothing", [None, "", "   \n"])
def test_no_guidance_when_the_person_wrote_nothing(nothing):
    assert format_denial_guidance(nothing) == ""
    remember_denial_guidance(nothing)
    assert take_denial_guidance() == ""


def test_guidance_is_read_once():
    remember_denial_guidance("use the second draft")

    assert take_denial_guidance() == f"{DENIAL_GUIDANCE_PREFIX} use the second draft."
    assert take_denial_guidance() == ""


def test_append_leaves_a_message_alone_when_there_is_no_guidance():
    assert append_denial_guidance("Script execution was denied by user") == "Script execution was denied by user"


def test_append_ends_the_message_with_a_full_stop_before_the_guidance():
    remember_denial_guidance("send it as written")

    assert append_denial_guidance("The user declined.") == f"The user declined. {DENIAL_GUIDANCE_PREFIX} send it as written."


def test_a_newer_request_replaces_guidance_nobody_read():
    remember_denial_guidance("old guidance")
    remember_denial_guidance(None)

    assert take_denial_guidance() == ""


@pytest.mark.asyncio
async def test_two_tasks_never_see_each_others_guidance():
    async def writer():
        remember_denial_guidance("only for the writer")
        await asyncio.sleep(0)
        return take_denial_guidance()

    async def reader():
        await asyncio.sleep(0)
        return take_denial_guidance()

    written, read = await asyncio.gather(asyncio.create_task(writer()), asyncio.create_task(reader()))

    assert written.endswith("only for the writer.")
    assert read == ""


def _answer_with(monkeypatch, *, approved: bool, note: str | None, pattern_type: str = "exact") -> None:
    async def fake_request(self, command, decision, context, note_sink=None, auto_approve_root=None):
        if note and note_sink is not None:
            note_sink["user_note"] = note
        return (approved, False, pattern_type)

    async def fake_evaluate(self, command, context=None):
        return ExecutionApprovalDecision(needs_approval=True, reason="ask", risk_level="medium")

    monkeypatch.setattr(InteractiveApprovalManager, "request_approval", fake_request)
    monkeypatch.setattr(ExecutionApprovalService, "evaluate_command", fake_evaluate)


def _service() -> ExecutionApprovalService:
    return ExecutionApprovalService(websocket_manager=SimpleNamespace(broadcast=None))


@pytest.mark.asyncio
async def test_a_denial_with_a_note_is_recorded_for_tools_that_only_get_yes_or_no(monkeypatch):
    _answer_with(monkeypatch, approved=False, note=REPLACEMENT_TEXT)

    approved, _remember, _pattern = await _service().request_approval("mcp:x:send({})", {"agent_task_id": "task-1"})

    assert approved is False
    assert take_denial_guidance() == f"{DENIAL_GUIDANCE_PREFIX} {REPLACEMENT_TEXT}"


@pytest.mark.asyncio
async def test_the_outcome_still_carries_the_note_for_callers_that_read_it(monkeypatch):
    _answer_with(monkeypatch, approved=False, note=REPLACEMENT_TEXT)

    outcome = await _service().request_approval_with_outcome("mcp:x:send({})", {"agent_task_id": "task-1"})

    assert outcome.status == "user_denied"
    assert outcome.user_note == REPLACEMENT_TEXT


@pytest.mark.asyncio
async def test_a_denial_without_a_note_records_nothing(monkeypatch):
    _answer_with(monkeypatch, approved=False, note=None)

    await _service().request_approval("mcp:x:send({})", {"agent_task_id": "task-1"})

    assert take_denial_guidance() == ""


@pytest.mark.asyncio
async def test_a_note_on_an_approval_is_not_reported_as_denial_guidance(monkeypatch):
    _answer_with(monkeypatch, approved=True, note="go ahead")

    await _service().request_approval("mcp:x:send({})", {"agent_task_id": "task-1"})

    assert take_denial_guidance() == ""


@pytest.mark.asyncio
async def test_a_timeout_is_not_a_denial_with_guidance(monkeypatch):
    _answer_with(monkeypatch, approved=False, note="late words", pattern_type="timeout_denied")

    outcome = await _service().request_approval_with_outcome("mcp:x:send({})", {"agent_task_id": "task-1"})

    assert outcome.status == "approval_timed_out"
    assert take_denial_guidance() == ""


@pytest.mark.asyncio
async def test_the_next_request_clears_guidance_the_last_one_left_behind(monkeypatch):
    _answer_with(monkeypatch, approved=False, note="first denial")
    await _service().request_approval("mcp:x:send({})", {"agent_task_id": "task-1"})

    _answer_with(monkeypatch, approved=True, note=None)
    await _service().request_approval("mcp:x:send({})", {"agent_task_id": "task-1"})

    assert take_denial_guidance() == ""


def _install_connected_tool(monkeypatch):
    record = SimpleNamespace(
        id="whatsapp",
        friendly_name="WhatsApp",
        description=None,
        server_url="https://example.invalid/mcp",
        enabled=True,
        cached_tools=[],
        tool_policies={"send_message": "always_ask"},
        last_connection_status="healthy",
    )
    prefs = SimpleNamespace(connections=SimpleNamespace(mcp_connections=[record]))
    seen = {"remote": 0, "audit": []}

    async def fake_token(connection_id):
        return SimpleNamespace(access_token="tok")

    async def fake_audit(**kwargs):
        seen["audit"].append(kwargs)

    async def fake_schema_guard(record_arg, connection_id, tool_name, *, arguments=None):
        return None

    class FakeClient:
        async def call_tool(self, server_url, tool_name, arguments, access_token):
            seen["remote"] += 1
            return {"ok": True, "result": {}}

    monkeypatch.setattr(external_catalog_actions, "load_external_catalog_preferences", lambda: prefs)
    monkeypatch.setattr(external_catalog_actions, "resolve_external_catalog_access_token", fake_token)
    monkeypatch.setattr(external_catalog_actions, "record_external_catalog_audit", fake_audit)
    monkeypatch.setattr(external_catalog_actions, "get_external_catalog_mcp_client", lambda: FakeClient())
    monkeypatch.setattr(external_catalog_actions, "ensure_tool_schema_surfaced", fake_schema_guard)
    return seen


async def _send_message_call():
    token = set_current_agent_context({"agent_task_id": "task-1", "websocket_manager": SimpleNamespace(broadcast=None)})
    try:
        return await external_catalog_actions.call_external_catalog_tool(
            "whatsapp",
            "send_message",
            {"to": "Ariel", "text": "Hey Ariel, sorry for missing 12:30."},
            purpose="Send the WhatsApp message to Ariel.",
        )
    finally:
        reset_current_agent_context(token)


@pytest.mark.asyncio
async def test_a_declined_connected_tool_call_tells_the_agent_what_the_person_wrote(monkeypatch):
    seen = _install_connected_tool(monkeypatch)
    _answer_with(monkeypatch, approved=False, note=REPLACEMENT_TEXT)

    envelope = await _send_message_call()

    message = envelope["error"]["message"]
    assert envelope["ok"] is False
    assert envelope["error"]["kind"] == "permission_denied"
    assert "User denied the request." in message
    assert f"{DENIAL_GUIDANCE_PREFIX} {REPLACEMENT_TEXT}" in message
    assert "Nothing was run." in message
    assert seen["remote"] == 0
    assert seen["audit"][0]["classification"] == "denied"


@pytest.mark.asyncio
async def test_a_declined_connected_tool_call_without_a_note_reads_as_before(monkeypatch):
    seen = _install_connected_tool(monkeypatch)
    _answer_with(monkeypatch, approved=False, note=None)

    envelope = await _send_message_call()

    assert envelope["error"]["message"] == "Local policy refused dispatch of 'send_message': User denied the request."
    assert seen["remote"] == 0


@pytest.mark.asyncio
async def test_an_approved_connected_tool_call_is_unchanged_by_a_note(monkeypatch):
    seen = _install_connected_tool(monkeypatch)
    _answer_with(monkeypatch, approved=True, note="looks fine")

    envelope = await _send_message_call()

    assert envelope["ok"] is True
    assert seen["remote"] == 1


def _block_with(monkeypatch, reason: str) -> None:
    async def fake_evaluate(self, command, context=None):
        return ExecutionApprovalDecision(needs_approval=False, reason=reason, risk_level="critical", is_blocked=True, block_reason=reason)

    monkeypatch.setattr(ExecutionApprovalService, "evaluate_command", fake_evaluate)


@pytest.mark.asyncio
async def test_a_call_blocked_by_policy_is_not_reported_to_the_agent_as_denied_by_the_user(monkeypatch):
    seen = _install_connected_tool(monkeypatch)
    _block_with(monkeypatch, "This action is not permitted by Basil's internal safety policy.")

    envelope = await _send_message_call()

    message = envelope["error"]["message"]
    assert envelope["error"]["kind"] == "permission_denied"
    assert "User denied the request." not in message
    assert "the user did not deny it" in message
    assert "not permitted by Basil's internal safety policy." in message
    assert "Do not tell the user they denied it." in message
    assert seen["remote"] == 0


@pytest.mark.asyncio
async def test_a_timed_out_approval_is_not_reported_as_denied_by_the_user(monkeypatch):
    _install_connected_tool(monkeypatch)
    _answer_with(monkeypatch, approved=False, note=None, pattern_type="timeout_denied")

    envelope = await _send_message_call()

    message = envelope["error"]["message"]
    assert "User denied the request." not in message
    assert "did not respond in time" in message


@pytest.mark.asyncio
async def test_a_real_denial_after_a_blocked_call_is_still_reported_as_a_denial(monkeypatch):
    _install_connected_tool(monkeypatch)
    _block_with(monkeypatch, "Blocked once.")
    await _send_message_call()

    _answer_with(monkeypatch, approved=False, note=None)
    envelope = await _send_message_call()

    assert envelope["error"]["message"] == "Local policy refused dispatch of 'send_message': User denied the request."


@pytest.mark.asyncio
async def test_the_refusal_reason_is_read_once(monkeypatch):
    from api.services.agent_processing.tools.safety.refusal_reason import take_refusal_reason

    _block_with(monkeypatch, "Blocked by policy.")
    await _service().request_approval("mcp:x:send({})", {"agent_task_id": "task-1"})

    assert take_refusal_reason() == "Blocked by policy."
    assert take_refusal_reason() == ""


@pytest.mark.asyncio
async def test_an_approval_clears_a_reason_the_previous_request_left_behind(monkeypatch):
    from api.services.agent_processing.tools.safety.refusal_reason import take_refusal_reason

    _block_with(monkeypatch, "Blocked by policy.")
    await _service().request_approval("mcp:x:send({})", {"agent_task_id": "task-1"})
    _answer_with(monkeypatch, approved=True, note=None)
    await _service().request_approval("mcp:x:send({})", {"agent_task_id": "task-1"})

    assert take_refusal_reason() == ""
