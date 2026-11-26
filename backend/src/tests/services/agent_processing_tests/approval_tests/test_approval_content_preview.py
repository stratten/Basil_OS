"""An approval for a send shows what would be sent, in the live event, after a reload, and on the recorded transcript card."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

import api.dependencies as dependencies_module
from api.core.models.preferences import ApprovalTimeoutBehavior
from api.routes.agent_tasks import provider_interaction_routes
from api.services.agent_processing.lifecycle.runtime.user_interaction_timeline import normalize_interaction_presentation
from api.services.agent_processing.tools.safety import interactive_approval
from api.services.agent_processing.tools.safety.approval_content_preview import (
    MAX_PREVIEW_FIELDS,
    MAX_PREVIEW_VALUE_CHARS,
    build_content_preview,
)
from api.services.agent_processing.tools.safety.approval_presentation import approval_presentation_fields
from api.services.agent_processing.tools.safety.command_generalization import CommandGeneralizer
from api.services.agent_processing.tools.safety.interactive_approval import InteractiveApprovalManager
from api.services.agent_processing.tools.safety.models import ExecutionApprovalDecision


class _Repository:
    def __init__(self) -> None:
        self.created: dict = {}
        self.record: dict = {}
        self.resolutions: list[dict] = []

    async def create_pending_approval(self, **kwargs):
        self.created = kwargs
        self.record = {
            "id": "approval-1",
            "agent_task_id": kwargs["agent_task_id"],
            "execution_type": kwargs["execution_type"],
            "command": kwargs["command"],
            "generalized_pattern": kwargs["generalized_pattern"],
            "script_content": kwargs["script_content"],
            "reason": kwargs["reason"],
            "risk_level": kwargs["risk_level"],
            "render_context": kwargs["render_context"],
            "status": "pending",
            "revision": 0,
        }
        return dict(self.record)

    async def get_approval(self, approval_id: str):
        return dict(self.record) if approval_id == "approval-1" else None

    async def resolve_pending_approval(self, **kwargs):
        self.resolutions.append(kwargs)
        self.record["status"] = "approved"
        return dict(self.record)

    async def list_pending_approvals_for_agent_task(self, agent_task_id: str):
        return [dict(self.record)] if self.record.get("status") == "pending" else []

    async def cancel_pending_approval(self, **_kwargs):
        self.record["status"] = "canceled"
        return dict(self.record)


class _WebSocket:
    def __init__(self) -> None:
        self.events: list[dict] = []
        self.published = asyncio.Event()

    async def broadcast(self, event: dict) -> None:
        self.events.append(event)
        self.published.set()


@pytest.fixture(autouse=True)
def _clear_pending_approvals():
    InteractiveApprovalManager._pending_approvals.clear()
    InteractiveApprovalManager._processing_approvals.clear()
    yield
    InteractiveApprovalManager._pending_approvals.clear()
    InteractiveApprovalManager._processing_approvals.clear()


def _patch(monkeypatch, repository) -> None:
    monkeypatch.setattr(
        dependencies_module,
        "get_sqlite_knowledge_service",
        lambda: SimpleNamespace(
            execution_approval_repository=repository,
            get_agent_task=AsyncMock(return_value=SimpleNamespace(status="running")),
        ),
    )
    monkeypatch.setattr(interactive_approval, "persist_timeline_entry", AsyncMock())
    monkeypatch.setattr(interactive_approval, "publish_conversation_agent_attention", AsyncMock())
    monkeypatch.setattr(interactive_approval, "clear_conversation_agent_attention", AsyncMock())
    monkeypatch.setattr(
        interactive_approval,
        "resolve_tool_execution_settings",
        lambda _context: SimpleNamespace(
            approval_timeout_seconds=30,
            timeout_behavior=ApprovalTimeoutBehavior.WAIT_FOREVER,
        ),
    )


def _manager(websocket: _WebSocket) -> InteractiveApprovalManager:
    return InteractiveApprovalManager(websocket_manager=websocket, generalizer=CommandGeneralizer())


_DECISION = ExecutionApprovalDecision(needs_approval=True, reason="Command not in whitelist", risk_level="medium")


LONG_BODY = "Hello Dana,\n\n" + ("This is a long paragraph of the email. " * 40) + "\n\nBest,\nStratten"


def _labels(preview):
    return [(entry["label"], entry["value"]) for entry in preview]


def test_a_whatsapp_send_shows_the_recipient_and_the_full_message():
    preview = build_content_preview({"recipient": "15551234567", "message": "Running ten minutes late."})

    assert _labels(preview) == [("To", "15551234567"), ("Message", "Running ten minutes late.")]
    assert all(entry["truncated"] is False for entry in preview)


def test_an_email_shows_every_recipient_the_subject_and_the_body_beyond_the_old_cut_off():
    preview = build_content_preview(
        {"to": ["dana@example.com", "lee@example.com"], "cc": ["boss@example.com"], "bcc": [], "subject": "Proposal", "body": LONG_BODY, "includeSignature": True}
    )

    assert _labels(preview)[:3] == [("To", "dana@example.com, lee@example.com"), ("Cc", "boss@example.com"), ("Subject", "Proposal")]
    assert preview[3]["label"] == "Message" and preview[3]["value"] == LONG_BODY and len(LONG_BODY) > 300


def test_sending_an_existing_draft_shows_its_recipients_and_subject():
    preview = build_content_preview({"draftId": "r-1", "recipients": ["dana@example.com"], "subject": "Proposal"})

    assert _labels(preview) == [("To", "dana@example.com"), ("Subject", "Proposal")]


def test_a_slack_post_uses_channel_and_text_and_argument_names_ignore_case_and_underscores():
    assert _labels(build_content_preview({"channel": "#general", "text": "Standup moved."})) == [("To", "#general"), ("Message", "Standup moved.")]
    assert _labels(build_content_preview({"HTML_BODY": "<p>Hi</p>"})) == [("Message", "<p>Hi</p>")]


def test_the_plain_body_wins_over_the_html_body():
    assert _labels(build_content_preview({"htmlBody": "<p>Hi</p>", "body": "Hi"})) == [("Message", "Hi")]


def test_a_very_long_message_is_cut_and_marked_so():
    preview = build_content_preview({"message": "x" * (MAX_PREVIEW_VALUE_CHARS + 500)})

    assert len(preview[0]["value"]) == MAX_PREVIEW_VALUE_CHARS and preview[0]["truncated"] is True


@pytest.mark.parametrize("arguments", [None, "text", 5, [], {}, {"query": "from:dana"}, {"message": ""}, {"to": []}, {"to": [3, None]}, {"message": {"nested": "x"}}, {"body": "   "}])
def test_calls_with_nothing_to_show_have_no_preview(arguments):
    assert build_content_preview(arguments) is None


def test_special_characters_are_kept_exactly():
    preview = build_content_preview({"message": "Quote \"this\" & <that> \u2014 \u00e9\u00e8 \U0001f600\nline two"})

    assert preview[0]["value"] == "Quote \"this\" & <that> \u2014 \u00e9\u00e8 \U0001f600\nline two"


def test_at_most_the_expected_number_of_fields_are_returned():
    preview = build_content_preview({"to": "a", "cc": "b", "bcc": "c", "subject": "d", "body": "e"})

    assert len(preview) <= MAX_PREVIEW_FIELDS


def test_the_agents_text_for_a_saved_draft_is_shown_under_its_own_label_beside_the_checked_recipients():
    preview = build_content_preview({"draftId": "r-1", "recipients": ["dana@example.com"], "subject": "Proposal"}, "Subject: Proposal\n\nHi Dana, the proposal is attached.")

    assert [(entry["label"], entry.get("source")) for entry in preview] == [("To", None), ("Subject", None), ("From the agent", "agent")]
    assert preview[2]["value"] == "Subject: Proposal\n\nHi Dana, the proposal is attached."


def test_the_agents_text_alone_is_enough_for_a_call_with_no_known_fields():
    preview = build_content_preview({"threadIds": ["a", "b"]}, "Archives the 2 newsletter threads from this week.")

    assert preview == [{"label": "From the agent", "value": "Archives the 2 newsletter threads from this week.", "truncated": False, "source": "agent"}]


def test_the_agents_text_is_not_repeated_when_it_is_just_the_message_the_call_already_shows():
    preview = build_content_preview({"recipient": "1", "message": "Hi there"}, "  Hi there ")

    assert _labels(preview) == [("To", "1"), ("Message", "Hi there")]


def test_the_agents_text_adds_context_when_it_differs_from_the_message():
    preview = build_content_preview({"recipient": "1", "message": "Hi there"}, "Replying to Dana's question about Friday.")

    assert [entry["label"] for entry in preview] == ["To", "Message", "From the agent"]


@pytest.mark.parametrize("details", [None, "", "   \n", 5, ["x"], {"a": 1}])
def test_blank_or_non_text_details_add_nothing(details):
    assert build_content_preview({"query": "x"}, details) is None
    assert [entry["label"] for entry in build_content_preview({"to": "a@b.c"}, details)] == ["To"]


def test_very_long_agent_text_is_cut_and_marked_and_the_field_count_stays_bounded():
    preview = build_content_preview({"to": "a", "cc": "b", "bcc": "c", "subject": "d", "body": "e"}, "z" * (MAX_PREVIEW_VALUE_CHARS + 10))

    assert len(preview) == MAX_PREVIEW_FIELDS
    assert preview[-1]["source"] == "agent" and preview[-1]["truncated"] is True and len(preview[-1]["value"]) == MAX_PREVIEW_VALUE_CHARS


def test_the_presentation_fields_include_the_preview_only_when_there_is_one():
    with_preview = approval_presentation_fields("mcp:WhatsApp:send_message({})", "mcp", {"arguments": {"recipient": "1", "message": "Hi"}, "purpose": "Sends a note."})
    without = approval_presentation_fields("mcp:Gmail:search_threads({})", "mcp", {"arguments": {"query": "from:dana"}, "purpose": "Searches mail."})

    assert _labels(with_preview["content_preview"]) == [("To", "1"), ("Message", "Hi")]
    assert "content_preview" not in without


def test_the_recorded_card_keeps_a_valid_preview_once_and_drops_malformed_entries():
    entries = [{"label": "To", "value": "dana@example.com", "truncated": False}, {"label": "", "value": "x"}, {"label": "Message"}, "junk", {"label": "Message", "value": "y" * 9000, "truncated": False}]

    recorded = normalize_interaction_presentation({"content_preview": entries})["content_preview"]

    assert [entry["label"] for entry in recorded] == ["To", "Message"]
    assert len(recorded[1]["value"]) == 8000 and recorded[1]["truncated"] is True
    assert normalize_interaction_presentation({"content_preview": recorded})["content_preview"] == recorded
    kept = normalize_interaction_presentation({"content_preview": [{"label": "From the agent", "value": "Hi", "source": "agent"}, {"label": "To", "value": "x", "source": "system"}]})["content_preview"]
    assert kept == [{"label": "From the agent", "value": "Hi", "truncated": False, "source": "agent"}, {"label": "To", "value": "x", "truncated": False}]
    assert "content_preview" not in normalize_interaction_presentation({"content_preview": "text"})
    assert "content_preview" not in normalize_interaction_presentation({"content_preview": []})


@pytest.mark.asyncio
async def test_the_live_event_the_stored_context_the_reload_and_the_transcript_all_carry_the_same_preview(monkeypatch):
    repository = _Repository()
    websocket = _WebSocket()
    _patch(monkeypatch, repository)
    recorder = AsyncMock()
    monkeypatch.setattr(interactive_approval, "record_user_interaction_asked", recorder)
    arguments = {"to": ["dana@example.com"], "subject": "Proposal", "body": LONG_BODY}
    request = asyncio.create_task(
        _manager(websocket).request_approval(
            command='mcp:Gmail:create_draft({"to":["dana@example.com"],"subject":"Proposal","body":"Hello Dana,\\n\\nThis is a long par',
            decision=_DECISION,
            context={"agent_task_id": "task-1", "source": "external_catalog", "purpose": "Drafts the proposal email.", "arguments": arguments},
        )
    )
    await websocket.published.wait()

    live = websocket.events[0]["context"]["content_preview"]
    assert _labels(live) == [("To", "dana@example.com"), ("Subject", "Proposal"), ("Message", LONG_BODY)]
    assert repository.created["render_context"]["content_preview"] == live
    recovered = (await provider_interaction_routes.get_pending_execution_approval("task-1")).approvals[0].context
    assert recovered["content_preview"] == live
    assert recorder.await_args.kwargs["presentation"]["content_preview"] == live
    request.cancel()
    with pytest.raises(asyncio.CancelledError):
        await request
