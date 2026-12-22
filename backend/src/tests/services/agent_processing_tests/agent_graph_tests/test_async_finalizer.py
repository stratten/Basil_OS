"""Unit tests for P2 async finalizer (provisional envelope + off-path verification)."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from api.services.agent_processing.lifecycle.execution_graph.async_finalizer import (
    FinalizeInputs,
    build_provisional_envelope,
    mark_verification_status,
    schedule_outcome_verification,
)


def _sample_inputs() -> FinalizeInputs:
    return FinalizeInputs(
        original_prompt="look up the file",
        agent_task_id="task-123",
        active_app="Finder",
        steps=[{"service": "file_service", "method": "find_file_for_llm", "success": True}],
        standardized_messages=["Here is the answer."],
        metrics={"steps_completed": 1, "steps_total": 1},
    )


@pytest.mark.asyncio
async def test_build_provisional_envelope_preserves_deterministic_partial_outcome():
    """Regression: the provisional envelope must show the deterministic finalizer's
    real outcome while verification is pending, never a manufactured success. A
    "pending" badge is honest; forcing success is not (this is the exact defect
    that let an unverified local-model result present as a false success)."""
    captured: dict = {}

    async def _fake_finalize(**kwargs):
        captured.update(kwargs)
        return {
            "success": False,
            "summary_text": "Partial result: The requested change could not be independently confirmed.\n\nHere is the answer.",
            "outcome": "partial",
            "outcome_reason": "The requested change could not be independently confirmed.",
            "errors": ["Unverified material effect"],
            "retry_hint": "Try again.",
            "result_payload": {
                "outcome": "partial",
                "outcome_reason": "The requested change could not be independently confirmed.",
                "files": [],
            },
        }

    with patch(
        "api.services.agent_processing.lifecycle.execution_graph.async_finalizer.finalize_agent_task_result",
        new=AsyncMock(side_effect=_fake_finalize),
    ):
        envelope = await build_provisional_envelope(_sample_inputs())

    assert envelope is not None
    assert envelope["result_payload"]["verification_status"] == "pending"
    assert captured["llm_model"] is None
    assert captured["is_local_model"] is True
    assert captured["success"] is None
    assert envelope["success"] is False
    assert envelope["outcome"] == "partial"
    assert envelope["summary_text"].startswith("Partial result:")
    assert envelope["outcome_reason"] == "The requested change could not be independently confirmed."
    assert envelope["errors"] == ["Unverified material effect"]
    assert envelope["retry_hint"] == "Try again."
    assert envelope["result_payload"]["outcome"] == "partial"


@pytest.mark.asyncio
async def test_build_provisional_envelope_without_visible_result_preserves_failure_eligibility():
    captured: dict = {}
    inputs = _sample_inputs()
    inputs.standardized_messages = []

    async def _fake_finalize(**kwargs):
        captured.update(kwargs)
        return {
            "success": False,
            "summary_text": "Workflow failed.",
            "result_payload": {"outcome": "failure", "files": []},
        }

    with patch(
        "api.services.agent_processing.lifecycle.execution_graph.async_finalizer.finalize_agent_task_result",
        new=AsyncMock(side_effect=_fake_finalize),
    ):
        envelope = await build_provisional_envelope(inputs)

    assert envelope is not None
    assert captured["success"] is None


@pytest.mark.asyncio
async def test_build_provisional_envelope_keeps_unverified_material_result_visually_pending():
    inputs = FinalizeInputs(
        original_prompt="Create a calendar draft.",
        agent_task_id=None,
        active_app="Outlook",
        steps=[{
            "service": "applescript_service",
            "method": "execute_applescript",
            "success": True,
            "needs_outcome_review": True,
            "outcome_verification_status": "unverified",
            "outcome_review": {
                "material_write": True,
                "verification_status": "unverified",
                "summary": "Outlook accepted the write but did not expose readback.",
                "evidence": {},
                "expected": {"title": "Planning"},
                "actual": {},
                "discrepancies": [],
            },
        }],
        standardized_messages=["Outlook accepted the draft and verification is pending."],
        metrics={"steps_completed": 1, "steps_total": 1},
    )

    envelope = await build_provisional_envelope(inputs)

    assert envelope is not None
    assert envelope["success"] is True
    assert envelope["outcome"] == "success"
    assert envelope["result_payload"]["outcome"] == "success"
    assert envelope["result_payload"]["verification_status"] == "pending"
    assert not envelope["summary_text"].startswith("Partial result:")
    assert "Outlook accepted the draft and verification is pending." in envelope["summary_text"]
    assert envelope["result_payload"]["outcome_review_issues"] == [
        "Step 1: Outlook accepted the write but did not expose readback."
    ]


@pytest.mark.asyncio
async def test_build_provisional_envelope_returns_none_on_failure():
    with patch(
        "api.services.agent_processing.lifecycle.execution_graph.async_finalizer.finalize_agent_task_result",
        new=AsyncMock(side_effect=RuntimeError("boom")),
    ):
        envelope = await build_provisional_envelope(_sample_inputs())
    assert envelope is None


def test_mark_verification_status_updates_payload():
    envelope = {"result_payload": {"outcome": "success"}}
    mark_verification_status(envelope, "resolved")
    assert envelope["result_payload"]["verification_status"] == "resolved"


@pytest.mark.asyncio
async def test_schedule_outcome_verification_persists_and_broadcasts_resolved():
    refined = {
        "success": True,
        "summary_text": "Verified answer.",
        "result_payload": {"outcome": "success", "files": [{"name": "doc.txt", "full_path": "/tmp/doc.txt"}]},
    }
    mock_finalize = AsyncMock(return_value=refined)
    mock_update = AsyncMock()
    mock_get_task = AsyncMock(return_value=SimpleNamespace(
        result_data={"agent_output": "keep me"},
        execution_timeline=[],
    ))
    mock_service = SimpleNamespace(
        _queries=SimpleNamespace(get_agent_task=mock_get_task),
        update_agent_task_status=mock_update,
    )
    mock_knowledge = SimpleNamespace(agent_task_service=mock_service)
    ws_manager = SimpleNamespace(broadcast=AsyncMock())

    with patch(
        "api.services.agent_processing.lifecycle.execution_graph.async_finalizer.finalize_agent_task_result",
        new=mock_finalize,
    ), patch(
        "api.dependencies.get_sqlite_knowledge_service",
        return_value=mock_knowledge,
    ):
        schedule_outcome_verification(
            inputs=_sample_inputs(),
            llm_model=MagicMock(),
            ws_manager=ws_manager,
            agent_task_id="task-123",
            root_task_id="root-1",
            previous_task_id=None,
            cancel_event=None,
        )
        await asyncio.sleep(0.05)

    mock_finalize.assert_awaited_once()
    assert mock_finalize.await_args.kwargs["llm_model"] is not None
    assert mock_finalize.await_args.kwargs["is_local_model"] is False

    mock_update.assert_awaited_once()
    update_kwargs = mock_update.await_args.kwargs
    assert update_kwargs["agent_task_id"] == "task-123"
    assert update_kwargs["result_data"]["finalizer_result"]["result_payload"]["verification_status"] == "resolved"
    assert update_kwargs["result_data"]["agent_output"] == "keep me"

    ws_manager.broadcast.assert_awaited_once()
    message = ws_manager.broadcast.await_args.args[0]
    assert message["event_type"] == "agent_task_outcome_update"
    assert message["result_payload"]["verification_status"] == "resolved"
    assert message["agent_task_id"] == "task-123"
    assert message["root_task_id"] == "root-1"


@pytest.mark.asyncio
async def test_refined_outcome_replaces_provisional_timeline_summary():
    refined = {
        "success": True,
        "summary_text": "Verified answer.",
        "result_payload": {
            "outcome": "success",
            "files": [],
            "steps": {"completed": 1, "total": 1},
        },
    }
    mock_finalize = AsyncMock(return_value=refined)
    mock_update = AsyncMock()
    mock_update_timeline = AsyncMock()
    provisional_summary = {
        "id": "final_summary",
        "type": "step",
        "body": "Partial result: I was only able to complete part of the request.",
        "metadata": {
            "source": "finalizer",
            "outcome": "partial",
            "verification_status": "pending",
        },
    }
    mock_get_task = AsyncMock(return_value=SimpleNamespace(
        result_data={"agent_output": "keep me"},
        execution_timeline=[
            {"id": "tool-1", "type": "tool_complete", "body": "Found answer."},
            provisional_summary,
        ],
    ))
    mock_service = SimpleNamespace(
        _queries=SimpleNamespace(get_agent_task=mock_get_task),
        _mutations=SimpleNamespace(update_execution_timeline=mock_update_timeline),
        update_agent_task_status=mock_update,
    )
    mock_knowledge = SimpleNamespace(agent_task_service=mock_service)

    with patch(
        "api.services.agent_processing.lifecycle.execution_graph.async_finalizer.finalize_agent_task_result",
        new=mock_finalize,
    ), patch(
        "api.dependencies.get_sqlite_knowledge_service",
        return_value=mock_knowledge,
    ):
        schedule_outcome_verification(
            inputs=_sample_inputs(),
            llm_model=MagicMock(),
            ws_manager=SimpleNamespace(broadcast=AsyncMock()),
            agent_task_id="task-123",
            root_task_id="root-1",
            previous_task_id=None,
            cancel_event=None,
        )
        await asyncio.sleep(0.05)

    mock_update_timeline.assert_awaited_once()
    timeline = mock_update_timeline.await_args.kwargs["timeline"]
    assert timeline[0] == {"id": "tool-1", "type": "tool_complete", "body": "Found answer."}
    assert timeline[1]["body"] == "Verified answer."
    assert timeline[1]["metadata"]["outcome"] == "success"
    assert timeline[1]["metadata"]["verification_status"] == "resolved"


@pytest.mark.asyncio
async def test_schedule_outcome_verification_skips_when_canceled():
    cancel_event = asyncio.Event()
    cancel_event.set()
    mock_finalize = AsyncMock()
    ws_manager = SimpleNamespace(broadcast=AsyncMock())

    with patch(
        "api.services.agent_processing.lifecycle.execution_graph.async_finalizer.finalize_agent_task_result",
        new=mock_finalize,
    ):
        schedule_outcome_verification(
            inputs=_sample_inputs(),
            llm_model=MagicMock(),
            ws_manager=ws_manager,
            agent_task_id="task-123",
            root_task_id=None,
            previous_task_id=None,
            cancel_event=cancel_event,
        )
        await asyncio.sleep(0.05)

    mock_finalize.assert_not_awaited()
    ws_manager.broadcast.assert_not_awaited()


async def _run_verification_with(refined, *, follow_up, gap_follow_up=None, inputs=None):
    mock_finalize = AsyncMock(return_value=refined)
    mock_update = AsyncMock()
    mock_get_task = AsyncMock(return_value=SimpleNamespace(result_data={}, execution_timeline=[]))
    mock_knowledge = SimpleNamespace(
        agent_task_service=SimpleNamespace(
            _queries=SimpleNamespace(get_agent_task=mock_get_task),
            update_agent_task_status=mock_update,
        )
    )
    ws_manager = SimpleNamespace(broadcast=AsyncMock())
    schedule = AsyncMock(return_value=follow_up)
    schedule.gap = AsyncMock(return_value=gap_follow_up)
    with patch(
        "api.services.agent_processing.lifecycle.execution_graph.async_finalizer.finalize_agent_task_result",
        new=mock_finalize,
    ), patch(
        "api.services.agent_processing.lifecycle.execution_graph.async_finalizer.schedule_follow_up_for_pending_work",
        new=schedule,
    ), patch(
        "api.services.agent_processing.lifecycle.execution_graph.async_finalizer.schedule_gap_continuation",
        new=schedule.gap,
    ), patch("api.dependencies.get_sqlite_knowledge_service", return_value=mock_knowledge):
        schedule_outcome_verification(
            inputs=inputs or _sample_inputs(),
            llm_model=MagicMock(),
            ws_manager=ws_manager,
            agent_task_id="task-123",
            root_task_id="root-1",
            previous_task_id=None,
            cancel_event=None,
        )
        await asyncio.sleep(0.05)
    return schedule, mock_update, ws_manager


def _pending_partial_envelope():
    return {
        "success": False,
        "outcome": "partial",
        "outcome_reason": "A check is still needed.",
        "summary_text": "Partial result: A check is still needed.\n\nThe delegated agent is running.",
        "result_payload": {"outcome": "partial", "outcome_reason": "A check is still needed.", "files": []},
        "pending_work": {"instructions": "Check the run.", "delay_minutes": 15},
    }


@pytest.mark.asyncio
async def test_pending_work_verdict_schedules_a_follow_up_and_resolves_as_waiting():
    follow_up = {"due_at": "2026-10-12T12:30:00+00:00", "instructions": "Check the run."}
    schedule, mock_update, ws_manager = await _run_verification_with(_pending_partial_envelope(), follow_up=follow_up)

    schedule.assert_awaited_once()
    assert schedule.await_args.kwargs["root_task_id"] == "root-1"
    assert schedule.await_args.kwargs["pending_work"] == {"instructions": "Check the run.", "delay_minutes": 15}

    stored = mock_update.await_args.kwargs["result_data"]["finalizer_result"]
    assert "pending_work" not in stored
    assert stored["success"] is True
    assert stored["result_payload"]["outcome"] == "success"
    assert mock_update.await_args.kwargs["status"] == "completed"

    message = ws_manager.broadcast.await_args.args[0]
    assert message["success"] is True
    assert message["outcome"] == "success"
    assert not message["result"].startswith("Partial result")
    assert message["result_payload"]["pending_follow_up_due_at"] == "2026-10-12T12:30:00+00:00"


@pytest.mark.asyncio
async def test_pending_work_verdict_stays_partial_when_nothing_could_be_scheduled():
    schedule, mock_update, ws_manager = await _run_verification_with(_pending_partial_envelope(), follow_up=None)

    schedule.assert_awaited_once()
    stored = mock_update.await_args.kwargs["result_data"]["finalizer_result"]
    assert "pending_work" not in stored
    assert stored["success"] is False
    assert stored["result_payload"]["outcome"] == "partial"
    assert ws_manager.broadcast.await_args.args[0]["result"].startswith("Partial result")


@pytest.mark.asyncio
async def test_verdict_without_pending_work_never_schedules():
    refined = {"success": True, "summary_text": "Done.", "result_payload": {"outcome": "success", "files": []}}
    schedule, _update, _ws = await _run_verification_with(refined, follow_up=None)
    schedule.assert_not_awaited()


def _gap_partial_envelope():
    return {
        "success": False,
        "outcome": "partial",
        "outcome_reason": "The sidebar was never built.",
        "summary_text": "Partial result: The sidebar was never built.",
        "result_payload": {"outcome": "partial", "outcome_reason": "The sidebar was never built.", "files": []},
        "continuation": "Build the sidebar from the attached reference.",
    }


@pytest.mark.asyncio
async def test_continuation_verdict_schedules_a_continuation_and_stays_partial():
    gap_follow_up = {"id": "fu-1", "instructions": "Build the sidebar from the attached reference."}
    schedule, mock_update, ws_manager = await _run_verification_with(
        _gap_partial_envelope(), follow_up=None, gap_follow_up=gap_follow_up
    )

    schedule.assert_not_awaited()
    schedule.gap.assert_awaited_once()
    assert schedule.gap.await_args.kwargs["root_task_id"] == "root-1"
    assert schedule.gap.await_args.kwargs["source_agent_task_id"] == "task-123"
    assert schedule.gap.await_args.kwargs["instructions"] == "Build the sidebar from the attached reference."

    stored = mock_update.await_args.kwargs["result_data"]["finalizer_result"]
    assert "continuation" not in stored
    assert stored["success"] is False
    assert stored["result_payload"]["outcome"] == "partial"
    assert stored["result_payload"]["continuation_scheduled"] is True
    message = ws_manager.broadcast.await_args.args[0]
    assert message["result"].startswith("Partial result")
    assert "Basil is continuing automatically" in message["result"]


@pytest.mark.asyncio
async def test_continuation_verdict_without_a_scheduled_row_is_plain_partial():
    schedule, mock_update, ws_manager = await _run_verification_with(_gap_partial_envelope(), follow_up=None, gap_follow_up=None)

    schedule.gap.assert_awaited_once()
    stored = mock_update.await_args.kwargs["result_data"]["finalizer_result"]
    assert "continuation" not in stored
    assert "continuation_scheduled" not in stored["result_payload"]
    assert "Basil is continuing" not in ws_manager.broadcast.await_args.args[0]["result"]


@pytest.mark.asyncio
async def test_pending_work_takes_precedence_over_a_continuation():
    envelope = _pending_partial_envelope()
    envelope["continuation"] = "Build the sidebar."
    follow_up = {"due_at": "2026-10-12T12:30:00+00:00", "instructions": "Check the run."}
    schedule, _update, _ws = await _run_verification_with(envelope, follow_up=follow_up)

    schedule.assert_awaited_once()
    schedule.gap.assert_not_awaited()


def _success_envelope_with_checklist_review():
    return {
        "success": True,
        "outcome": "success",
        "summary_text": "Five proposals.",
        "result_payload": {"outcome": "success", "files": []},
        "checklist_review": {"items": [{"item": "abcd1234", "status": "waiting_user", "reason": "Only proposed.", "waiting_on": ""}], "new_items": []},
    }


@pytest.mark.asyncio
async def test_checklist_review_is_applied_to_this_chain_and_never_stored_or_broadcast():
    apply_review = AsyncMock(return_value={"updated": 1, "created": 0, "skipped": []})
    with patch("api.services.agent_processing.lifecycle.runtime.agent_checklist_signoff.apply_checklist_review", new=apply_review):
        _schedule, mock_update, ws_manager = await _run_verification_with(_success_envelope_with_checklist_review(), follow_up=None)

    apply_review.assert_awaited_once()
    _knowledge, ids, review = apply_review.await_args.args
    assert ids == {"root_task_id": "root-1", "agent_task_id": "task-123"}
    assert review["items"][0]["status"] == "waiting_user"
    stored = mock_update.await_args.kwargs["result_data"]["finalizer_result"]
    assert "checklist_review" not in stored and stored["success"] is True
    assert "checklist_review" not in ws_manager.broadcast.await_args.args[0].get("result", "")


@pytest.mark.asyncio
async def test_a_failing_checklist_sign_off_never_changes_the_verified_outcome():
    apply_review = AsyncMock(side_effect=RuntimeError("database offline"))
    with patch("api.services.agent_processing.lifecycle.runtime.agent_checklist_signoff.apply_checklist_review", new=apply_review):
        _schedule, mock_update, _ws = await _run_verification_with(_success_envelope_with_checklist_review(), follow_up=None)

    apply_review.assert_awaited_once()
    stored = mock_update.await_args.kwargs["result_data"]["finalizer_result"]
    assert stored["success"] is True and stored["result_payload"]["outcome"] == "success" and "checklist_review" not in stored


@pytest.mark.asyncio
async def test_a_verdict_without_a_checklist_review_never_touches_the_checklist():
    apply_review = AsyncMock()
    refined = {"success": True, "summary_text": "Done.", "result_payload": {"outcome": "success", "files": []}}
    with patch("api.services.agent_processing.lifecycle.runtime.agent_checklist_signoff.apply_checklist_review", new=apply_review):
        await _run_verification_with(refined, follow_up=None)

    apply_review.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_declined_model_run_schedules_no_follow_up_and_no_gap_continuation():
    inputs = _sample_inputs()
    inputs.model_declined = {"stop_reason": "refusal"}
    refined = _pending_partial_envelope()
    refined["continuation"] = "Run the check now."

    schedule, mock_update, ws_manager = await _run_verification_with(
        refined, follow_up={"due_at": "2026-10-12T12:30:00+00:00"}, gap_follow_up={"id": "gap-1", "instructions": "x"}, inputs=inputs,
    )

    schedule.assert_not_awaited()
    schedule.gap.assert_not_awaited()
    mock_update.assert_awaited()


@pytest.mark.asyncio
async def test_gated_run_never_schedules_a_continuation_or_follow_up():
    """A surface run that only offered an agent is judged incomplete by the outcome check; that verdict must not start the agent work the user has not approved."""
    gated = _sample_inputs()
    gated.delegation_gated = True

    gap_schedule, mock_update, _ws = await _run_verification_with(_gap_partial_envelope(), follow_up=None, gap_follow_up={"id": "fu-1"}, inputs=gated)
    gap_schedule.gap.assert_not_awaited()
    stored = mock_update.await_args.kwargs["result_data"]["finalizer_result"]
    assert "continuation_scheduled" not in stored["result_payload"]

    pending_schedule, _update, _ws = await _run_verification_with(
        _pending_partial_envelope(), follow_up={"due_at": "2026-10-12T12:30:00+00:00", "instructions": "Check the run."}, inputs=gated
    )
    pending_schedule.assert_not_awaited()


@pytest.mark.asyncio
async def test_ungated_run_still_schedules_a_continuation():
    schedule, _update, _ws = await _run_verification_with(_gap_partial_envelope(), follow_up=None, gap_follow_up={"id": "fu-1", "instructions": "x"})
    schedule.gap.assert_awaited_once()


def test_run_is_delegation_gated_only_for_unconfirmed_surface_requests():
    from api.services.agent_processing.lifecycle.execution_graph.agent_graph_nodes import _run_is_delegation_gated

    surface = {"surface": "pensieve", "surface_instance_id": "s1"}

    def context(**options):
        return {"execution_options": {"surface_context": surface, **options}}

    assert _run_is_delegation_gated(context(confirm_before_delegating=True)) is True
    assert _run_is_delegation_gated(context(confirm_before_delegating=True, delegation_confirmed=True)) is False
    assert _run_is_delegation_gated(context(confirm_before_delegating=False)) is False
    assert _run_is_delegation_gated({}) is False
    assert _run_is_delegation_gated(None) is False
