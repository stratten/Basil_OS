from __future__ import annotations

import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from api.routes.agent_tasks import run_control_routes
from api.services.agent_processing.shared import agent_run_control
from api.services.agent_processing.shared.agent_run_control import AgentRunControl, run_control_for


def _request():
    service = SimpleNamespace(agent_task_orchestrator=None, broadcast=AsyncMock())
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(agent_task_submission_service=service)))


@pytest.fixture(autouse=True)
def isolated_state(monkeypatch):
    agent_run_control._controls.clear()
    agent_run_control._ended_runs.clear()
    monkeypatch.setattr(
        run_control_routes,
        "_get_agent_task_or_raise",
        AsyncMock(return_value=SimpleNamespace(status="processing", result_data=None)),
    )
    yield
    agent_run_control._controls.clear()
    agent_run_control._ended_runs.clear()


async def _send(text: str, reference_paths: list[str] | None = None, task_id: str = "task-1"):
    return await run_control_routes.send_run_message(
        agent_task_id=task_id,
        request=_request(),
        body=run_control_routes.RunMessageRequest(text=text, reference_paths=reference_paths or []),
    )


async def _queued(task_id: str = "task-1"):
    return await run_control_routes.list_queued_notes(agent_task_id=task_id, request=_request())


def test_pending_lists_notes_oldest_first_without_taking_them():
    control = AgentRunControl()
    control.attach()
    first = control.enqueue("first")
    second = control.enqueue("second")

    assert [note.message_id for note in control.pending()] == [first.message_id, second.message_id]
    assert [note.message_id for note in control.pending()] == [first.message_id, second.message_id]
    assert [note.message_id for note in control.drain()] == [first.message_id, second.message_id]
    assert control.pending() == []


def test_cancel_removes_only_the_named_note_and_keeps_the_order_of_the_rest():
    control = AgentRunControl()
    control.attach()
    first = control.enqueue("first")
    second = control.enqueue("second")
    third = control.enqueue("third")

    assert control.cancel(second.message_id) == second
    assert [note.message_id for note in control.drain()] == [first.message_id, third.message_id]


def test_cancel_finds_nothing_for_an_unknown_or_already_read_note():
    control = AgentRunControl()
    control.attach()
    note = control.enqueue("read soon")
    assert control.cancel("note_unknown") is None
    control.drain()
    assert control.cancel(note.message_id) is None


def test_a_note_is_either_read_or_canceled_even_when_both_happen_at_once():
    for _ in range(200):
        control = AgentRunControl()
        control.attach()
        note = control.enqueue("race")
        results: dict[str, object] = {}
        start = threading.Barrier(2)

        def cancel() -> None:
            start.wait()
            results["canceled"] = control.cancel(note.message_id)

        def read() -> None:
            start.wait()
            results["read"] = control.drain()

        threads = [threading.Thread(target=cancel), threading.Thread(target=read)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        was_canceled = results["canceled"] is not None
        was_read = len(results["read"]) == 1
        assert was_canceled != was_read


@pytest.mark.asyncio
async def test_the_list_shows_what_was_typed_and_how_many_files_went_with_it():
    await _send("Use blue paint", ["/Users/me/a.txt", "/Users/me/b.txt", "/Users/me/a.txt"])

    [note] = (await _queued()).notes
    assert note.text == "Use blue paint"
    assert note.attachment_count == 2
    assert note.message_id.startswith("note_")
    assert note.queued_at


@pytest.mark.asyncio
async def test_the_list_is_empty_for_a_run_with_no_queue_and_does_not_create_one():
    assert (await _queued("nothing-queued")).notes == []
    assert agent_run_control.existing_run_control("nothing-queued") is None


@pytest.mark.asyncio
async def test_a_note_held_before_the_loop_attaches_is_listed():
    await _send("Held until the loop starts")
    assert run_control_for("task-1").is_attached() is False
    assert [note.text for note in (await _queued()).notes] == ["Held until the loop starts"]


@pytest.mark.asyncio
async def test_canceling_removes_the_note_so_the_loop_never_reads_it():
    first = await _send("Keep this one")
    second = await _send("Take this one back")

    canceled = await run_control_routes.cancel_queued_note(
        agent_task_id="task-1", message_id=second.message_id, request=_request()
    )

    assert (canceled.success, canceled.status, canceled.message_id) == (True, "canceled", second.message_id)
    assert [note.message_id for note in (await _queued()).notes] == [first.message_id]
    control = run_control_for("task-1")
    control.attach()
    assert [note.text for note in control.drain()] == ["Keep this one"]


@pytest.mark.asyncio
async def test_canceling_a_note_the_loop_already_read_is_refused():
    sent = await _send("Already read")
    run_control_for("task-1").drain()

    with pytest.raises(HTTPException) as refused:
        await run_control_routes.cancel_queued_note(
            agent_task_id="task-1", message_id=sent.message_id, request=_request()
        )
    assert refused.value.status_code == 409


@pytest.mark.asyncio
async def test_canceling_twice_or_for_a_task_with_no_queue_is_refused():
    sent = await _send("Once only")
    await run_control_routes.cancel_queued_note(agent_task_id="task-1", message_id=sent.message_id, request=_request())

    for task_id, message_id in (("task-1", sent.message_id), ("never-queued", "note_x")):
        with pytest.raises(HTTPException) as refused:
            await run_control_routes.cancel_queued_note(
                agent_task_id=task_id, message_id=message_id, request=_request()
            )
        assert refused.value.status_code == 409


@pytest.mark.asyncio
async def test_a_note_canceled_from_one_task_cannot_remove_another_tasks_note():
    other = await _send("Belongs to the other task", task_id="task-2")
    await _send("Mine", task_id="task-1")

    with pytest.raises(HTTPException):
        await run_control_routes.cancel_queued_note(
            agent_task_id="task-1", message_id=other.message_id, request=_request()
        )
    assert [note.text for note in (await _queued("task-2")).notes] == ["Belongs to the other task"]
