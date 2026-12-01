import pytest

from api.services.voice_mode import session_actions
from api.services.voice_mode.speech_queue import PRIORITY_PROACTIVE

from .support import make_task


@pytest.mark.asyncio
async def test_approval_requests_are_announced_once_with_a_bounded_reason(harness):
    session = harness.build()
    event = {"event_type": "execution_approval_request", "approval_id": "a1", "reason": "r" * 400}
    await session._on_broadcast_event(event)
    await session._on_broadcast_event(event)
    assert harness.queued_text() == ["Basil needs your approval on screen. " + "r" * session_actions.APPROVAL_REASON_LIMIT]
    assert session._queue._items[0].priority == PRIORITY_PROACTIVE and session._last_approval_at == harness.clock.now
    await session._on_broadcast_event({"event_type": "execution_approval_request", "approval_id": "a2"})
    assert harness.queued_text()[-1] == "Basil needs your approval on screen."
    await session._on_broadcast_event({"event_type": "execution_approval_request"})
    assert len(harness.queued_text()) == 2


@pytest.mark.asyncio
async def test_approval_announcements_can_be_turned_off(harness):
    session = harness.build(announce_approvals=False)
    await session._on_broadcast_event({"event_type": "execution_approval_request", "approval_id": "a1", "reason": "x"})
    assert harness.queued_text() == [] and session._last_approval_at == float("-inf")


@pytest.mark.asyncio
async def test_completion_announcements_can_be_turned_off(harness):
    session = harness.build(speak_task_completions=False)
    harness.knowledge.tasks["t1"] = make_task("t1")
    await session._on_terminal("t1", "completed")
    await session._on_attention("t1")
    assert harness.queued_text() == [] and session._pending_attention == {}


@pytest.mark.asyncio
async def test_attention_requests_are_announced_once_and_can_be_announced_again_after_clearing(harness):
    session = harness.build()
    harness.knowledge.tasks["t1"] = make_task("t1", title="Report", status="awaiting_user_input")
    await session._on_attention("t1")
    await session._on_attention("t1")
    assert [event.task_id for event in session._supervision_feed.pending] == ["t1"]
    assert session._supervision_feed.pending[0].text == "Report needs your input. Tell me what you'd like and I'll pass it along."
    assert session._pending_attention == {"t1": "Report"}
    await session._on_attention_cleared("t1")
    assert session._pending_attention == {} and session._supervision_feed.pending == []
    await session._on_attention("t1")
    assert [event.task_id for event in session._supervision_feed.pending] == ["t1"]
    await session._on_attention("ghost")
    assert [event.task_id for event in session._supervision_feed.pending] == ["t1"]
