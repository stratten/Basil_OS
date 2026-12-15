"""Provisional (no-LLM) finalization must not mechanically fail a run because of intermediate tool errors."""

from __future__ import annotations

from typing import Any, Dict, List

import pytest

from api.services.agent_processing.lifecycle.finalization.result_finalizer_tool import (
    finalize_agent_task_result,
)


def _catalog_step(
    tool_name: str,
    *,
    success: bool,
    arguments: Dict[str, Any] | None = None,
    connection_id: str = "conn-1",
) -> Dict[str, Any]:
    return {
        "service": "external_catalog",
        "method": "invoke",
        "success": success,
        "tool_input": {
            "action": "call_tool",
            "connection_id": connection_id,
            "tool_name": tool_name,
            "arguments": arguments or {},
        },
    }


async def _provisional(
    steps: List[Dict[str, Any]],
    standardized_messages: List[str] | None = None,
) -> Dict[str, Any]:
    return await finalize_agent_task_result(
        original_prompt="How is the Lido request progressing?",
        agent_task_id=None,
        active_app="Cursor",
        steps=steps,
        standardized_messages=(
            standardized_messages
            if standardized_messages is not None
            else ["REQ-2026-0636 is ready for final review."]
        ),
        metrics={"steps_completed": len(steps), "steps_total": len(steps)},
        llm_model=None,
        is_local_model=True,
    )


@pytest.mark.asyncio
async def test_the_provisional_outcome_is_success_when_a_failed_tool_call_was_retried():
    steps = [
        _catalog_step("speakeasy_get_request_timeline", success=False),
        _catalog_step("speakeasy_get_request_timeline", success=True),
    ]

    envelope = await _provisional(steps)

    assert envelope["outcome"] == "success"
    assert envelope["success"] is True
    assert not envelope["summary_text"].startswith("Partial result")


@pytest.mark.asyncio
async def test_the_provisional_outcome_does_not_mechanically_fail_when_an_intermediate_tool_failed():
    steps = [
        _catalog_step("speakeasy_list_requests", success=True),
        _catalog_step("speakeasy_get_request_timeline", success=False),
    ]

    envelope = await _provisional(steps)

    assert envelope["outcome"] == "success"
    assert envelope["success"] is True
    assert not envelope["summary_text"].startswith("Partial result")


@pytest.mark.asyncio
async def test_the_provisional_outcome_fails_only_when_no_text_and_no_files_were_produced():
    steps = [_catalog_step("speakeasy_get_request_timeline", success=False)]

    envelope = await _provisional(steps, standardized_messages=[])

    assert envelope["outcome"] == "failure"
    assert envelope["success"] is False
