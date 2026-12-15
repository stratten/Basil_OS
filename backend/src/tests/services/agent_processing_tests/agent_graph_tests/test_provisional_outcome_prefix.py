"""The unverified first pass must not open its text with a failure sentence that no model has confirmed, and must put it back if a hard-abort pass becomes the final one."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, Dict, List, Optional
from unittest.mock import AsyncMock, patch

import pytest

from api.services.agent_processing.lifecycle.execution_graph import async_finalizer
from api.services.agent_processing.lifecycle.execution_graph.async_finalizer import (
    FinalizeInputs,
    build_provisional_envelope,
    mark_verification_status,
)
from api.services.agent_processing.lifecycle.finalization.result_finalizer_tool import finalize_agent_task_result

ANSWER = "REQ-2026-0636 is ready for final review."
APOLOGY_START = "Partial result: The final response did not complete cleanly"
TRUNCATED_SYNTHESIS_EVIDENCE: Dict[str, Any] = {
    "terminal": {"reason": "max_tokens", "truncated": True},
}


def _steps(*, failed_step: bool = False) -> List[Dict[str, Any]]:
    steps: List[Dict[str, Any]] = [
        {"service": "external_catalog", "method": "invoke", "success": True, "tool_input": {"action": "call_tool", "connection_id": "c1", "tool_name": "list_requests", "arguments": {}}},
    ]
    if failed_step:
        steps.append(
            {"service": "external_catalog", "method": "invoke", "success": False, "tool_input": {"action": "call_tool", "connection_id": "c1", "tool_name": "get_timeline", "arguments": {"requestId": "r1"}}}
        )
    return steps


def _inputs(*, synthesis_evidence: Optional[Dict[str, Any]] = None, failed_step: bool = False) -> FinalizeInputs:
    steps = _steps(failed_step=failed_step)
    return FinalizeInputs(
        original_prompt="How is the request progressing?",
        agent_task_id="task-1",
        active_app="Cursor",
        steps=steps,
        standardized_messages=[ANSWER],
        metrics={"steps_completed": len(steps), "steps_total": len(steps)},
        synthesis_evidence=synthesis_evidence,
    )


async def _finalize(*, synthesis_evidence: Optional[Dict[str, Any]] = None, failed_step: bool = False, provisional: bool) -> Dict[str, Any]:
    steps = _steps(failed_step=failed_step)
    return await finalize_agent_task_result(
        original_prompt="How is the request progressing?",
        agent_task_id=None,
        active_app="Cursor",
        steps=steps,
        standardized_messages=[ANSWER],
        metrics={"steps_completed": len(steps), "steps_total": len(steps)},
        llm_model=None,
        is_local_model=True,
        synthesis_evidence=synthesis_evidence,
        provisional=provisional,
    )


@pytest.mark.asyncio
async def test_a_provisional_pass_with_an_intermediate_failed_step_stays_clean_and_withholds_nothing():
    envelope = await _finalize(failed_step=True, provisional=True)

    assert envelope["success"] is True
    assert envelope["outcome"] == "success"
    assert not envelope["summary_text"].startswith("Partial result")
    assert "withheld_outcome_prefix" not in envelope
    assert ANSWER in envelope["summary_text"]


@pytest.mark.asyncio
async def test_a_provisional_pass_with_a_hard_truncation_leaves_the_apology_out_of_the_text():
    envelope = await _finalize(synthesis_evidence=TRUNCATED_SYNTHESIS_EVIDENCE, provisional=True)

    assert envelope["outcome"] == "partial"
    assert not envelope["summary_text"].startswith("Partial result")
    assert ANSWER in envelope["summary_text"]
    assert envelope["withheld_outcome_prefix"].startswith(APOLOGY_START)
    assert envelope["withheld_outcome_prefix"].endswith("\n\n")


@pytest.mark.asyncio
async def test_the_withheld_prefix_plus_the_provisional_text_is_exactly_the_old_text():
    provisional = await _finalize(synthesis_evidence=TRUNCATED_SYNTHESIS_EVIDENCE, provisional=True)
    verified_style = await _finalize(synthesis_evidence=TRUNCATED_SYNTHESIS_EVIDENCE, provisional=False)

    assert verified_style["summary_text"].startswith(APOLOGY_START)
    assert "withheld_outcome_prefix" not in verified_style
    assert provisional["withheld_outcome_prefix"] + provisional["summary_text"] == verified_style["summary_text"]


@pytest.mark.asyncio
async def test_a_clean_provisional_pass_is_unchanged_and_withholds_nothing():
    provisional = await _finalize(provisional=True)
    normal = await _finalize(provisional=False)

    assert "withheld_outcome_prefix" not in provisional
    assert provisional["summary_text"] == normal["summary_text"]


@pytest.mark.asyncio
async def test_resolving_the_provisional_envelope_puts_the_prefix_back_once():
    envelope = await _finalize(synthesis_evidence=TRUNCATED_SYNTHESIS_EVIDENCE, provisional=True)
    full_text = (await _finalize(synthesis_evidence=TRUNCATED_SYNTHESIS_EVIDENCE, provisional=False))["summary_text"]

    mark_verification_status(envelope, "pending")
    assert not envelope["summary_text"].startswith("Partial result")
    assert "withheld_outcome_prefix" in envelope

    mark_verification_status(envelope, "resolved")
    assert envelope["summary_text"] == full_text
    assert "withheld_outcome_prefix" not in envelope
    assert envelope["result_payload"]["verification_status"] == "resolved"

    mark_verification_status(envelope, "resolved")
    assert envelope["summary_text"] == full_text


def test_resolving_an_envelope_with_nothing_withheld_changes_no_text():
    envelope = {"summary_text": "All done.", "result_payload": {}}

    mark_verification_status(envelope, "resolved")

    assert envelope["summary_text"] == "All done."


@pytest.mark.asyncio
async def test_build_provisional_envelope_hides_the_apology_and_marks_the_result_pending():
    envelope = await build_provisional_envelope(_inputs(synthesis_evidence=TRUNCATED_SYNTHESIS_EVIDENCE))

    assert envelope is not None
    assert envelope["result_payload"]["verification_status"] == "pending"
    assert envelope["success"] is False
    assert not envelope["summary_text"].startswith("Partial result")
    assert ANSWER in envelope["summary_text"]


@pytest.mark.asyncio
async def test_a_verification_that_cannot_finish_publishes_the_restored_text():
    envelope = await build_provisional_envelope(_inputs(synthesis_evidence=TRUNCATED_SYNTHESIS_EVIDENCE))
    assert envelope is not None
    broadcast = AsyncMock()
    ws_manager = SimpleNamespace(broadcast=broadcast)

    with patch.object(async_finalizer, "_persist_refined_outcome", new=AsyncMock()):
        await async_finalizer._resolve_with_provisional(
            envelope, ws_manager, "task-1", None, None, async_finalizer._VerifierReasoningRecorder(None, "task-1")
        )

    update = broadcast.await_args.args[0]
    assert update["event_type"] == "agent_task_outcome_update"
    assert update["result"].startswith(APOLOGY_START)
    assert update["result_payload"]["verification_status"] == "resolved"
    # The provisional envelope that other code still holds is not changed by the fallback.
    assert not envelope["summary_text"].startswith("Partial result")
