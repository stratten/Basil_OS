"""The approval card for an AppleScript says why the script asks, using the script check's own reason instead of the shell check's guess about the description."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.core.models.preferences import ExecutionApprovalMode, ToolExecutionSettings
from api.services.agent_processing.tools.safety.execution_approval_service import ExecutionApprovalService

REFUSAL = "the line 'make new event' uses the verb or word 'make'"


def _settings(monkeypatch, *, auto_approve_read_only: bool) -> None:
    stub = SimpleNamespace(
        tool_execution=ToolExecutionSettings(
            approval_mode=ExecutionApprovalMode.WHITELIST_ONLY,
            whitelisted_commands=[],
            auto_approve_read_only=auto_approve_read_only,
            safe_execution_mode=False,
        )
    )
    monkeypatch.setattr("api.services.agent_processing.tools.safety.approval_override.load_preferences", lambda: stub)


@pytest.mark.asyncio
async def test_the_card_gives_the_script_checks_reason(monkeypatch):
    _settings(monkeypatch, auto_approve_read_only=True)

    decision = await ExecutionApprovalService(websocket_manager=None).evaluate_command(
        "AppleScript: Add a calendar event", {"execution_type": "applescript", "script_read_only_refusal": REFUSAL}
    )

    assert decision.needs_approval is True
    assert decision.reason == f"Needs your approval because {REFUSAL}"
    assert "AppleScript:" not in decision.reason


@pytest.mark.asyncio
async def test_the_card_does_not_blame_the_description_when_the_script_check_gave_no_reason(monkeypatch):
    _settings(monkeypatch, auto_approve_read_only=True)

    decision = await ExecutionApprovalService(websocket_manager=None).evaluate_command("AppleScript: Add a calendar event", {"execution_type": "applescript"})

    assert decision.needs_approval is True
    assert decision.reason == "Command not in whitelist"


@pytest.mark.asyncio
async def test_the_reason_is_ignored_when_read_only_auto_approval_is_off(monkeypatch):
    _settings(monkeypatch, auto_approve_read_only=False)

    decision = await ExecutionApprovalService(websocket_manager=None).evaluate_command(
        "AppleScript: Add a calendar event", {"execution_type": "applescript", "script_read_only_refusal": REFUSAL}
    )

    assert decision.needs_approval is True
    assert decision.reason == "Command not in whitelist"


@pytest.mark.asyncio
async def test_a_shell_command_still_gets_the_shell_reason_even_if_a_script_reason_is_present(monkeypatch):
    _settings(monkeypatch, auto_approve_read_only=True)

    decision = await ExecutionApprovalService(websocket_manager=None).evaluate_command("mdutil -a -i off", {"script_read_only_refusal": REFUSAL})

    assert decision.reason == "Needs your approval because 'mdutil' is not on the read-only list, and no remembered approval covers it"
