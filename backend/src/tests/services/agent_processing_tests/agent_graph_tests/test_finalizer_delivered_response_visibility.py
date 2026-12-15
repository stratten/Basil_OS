"""The finalizer evaluator must see the whole delivered response and must not run regex numbered-item overrides."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.core.models.base_model import ModelCapability, ModelMetadata
from api.services.agent_processing.lifecycle.finalization.evaluation import (
    MAX_DELIVERED_RESPONSE_CHARS,
    _resolve_max_output_chars,
    build_evaluation_prompt,
)
from api.services.agent_processing.lifecycle.finalization.result_finalizer_tool import (
    finalize_agent_task_result,
)


def _metadata(*, parameters=None, context_window=None) -> ModelMetadata:
    fields = {
        "name": "model",
        "version": "1",
        "source": "test",
        "capabilities": {ModelCapability.REASONING},
        "description": "test model",
        "parameters": parameters or {},
        "requirements": {},
        "memory_requirements": "0MB",
    }
    if context_window is not None:
        fields["context_window"] = context_window
    return ModelMetadata(**fields)


class _ModelWithoutContextField:
    """Shaped like the Claude and OpenAI models: a window attribute and metadata that leaves `context_window` at its default."""

    def __init__(self, max_context_length=None, parameters=None):
        if max_context_length is not None:
            self.max_context_length = max_context_length
        self._parameters = parameters or {}

    def get_metadata(self):
        return _metadata(parameters=self._parameters)


# --- how much of the response the evaluator is given ---------------------------------------------


def test_a_model_that_leaves_the_metadata_window_at_its_default_is_not_capped_at_three_thousand_characters():
    assert _metadata().context_window == 2048

    assert _resolve_max_output_chars(_ModelWithoutContextField(max_context_length=200000)) == MAX_DELIVERED_RESPONSE_CHARS


def test_the_window_listed_in_the_metadata_parameters_is_used_when_the_model_has_no_attribute():
    model = _ModelWithoutContextField(parameters={"context_window": 200000})

    assert _resolve_max_output_chars(model) == MAX_DELIVERED_RESPONSE_CHARS


def test_a_small_real_window_still_limits_the_response_shown():
    assert _resolve_max_output_chars(_ModelWithoutContextField(max_context_length=8000)) == 12000


def test_the_metadata_field_is_the_last_resort():
    model = SimpleNamespace(get_metadata=lambda: _metadata(context_window=8000))

    assert _resolve_max_output_chars(model) == 12000


def test_a_model_that_reports_nothing_gets_the_full_allowance():
    assert _resolve_max_output_chars(SimpleNamespace()) == MAX_DELIVERED_RESPONSE_CHARS


def test_a_model_whose_metadata_fails_still_gets_the_full_allowance():
    def broken():
        raise RuntimeError("metadata unavailable")

    assert _resolve_max_output_chars(SimpleNamespace(get_metadata=broken)) == MAX_DELIVERED_RESPONSE_CHARS


def test_the_floor_keeps_a_tiny_window_from_hiding_the_response():
    assert _resolve_max_output_chars(_ModelWithoutContextField(max_context_length=100)) == 2000


def _prompt(output: str, max_output_chars: int) -> str:
    return build_evaluation_prompt(
        original_prompt="Review my five most recent emails.",
        self_assessment=None,
        full_agent_output=output,
        max_output_chars=max_output_chars,
        steps=[],
        tool_error_history=None,
        evaluation_context=None,
    )


def test_a_response_that_fits_is_given_whole_with_no_clip_notice():
    prompt = _prompt("The whole response.", 5000)

    assert "The whole response." in prompt
    assert "NOT PART OF THE RESPONSE" not in prompt


def test_a_clipped_response_is_labeled_so_the_cut_is_not_read_as_the_response_ending():
    output = "A" * 300 + "Also ch" + "B" * 700

    prompt = _prompt(output, 307)

    assert "Also ch" in prompt
    assert "B" * 10 not in prompt
    assert "continues for 700 more characters" in prompt
    assert "do not judge the response as ending mid-sentence" in prompt


# --- no regex numbered-item override ---------------------------------------------------------------


@pytest.mark.asyncio
async def test_provisional_finalizer_does_not_apply_regex_numbered_item_failure_override():
    envelope = await finalize_agent_task_result(
        original_prompt="Write 5 emails for the launch.",
        agent_task_id=None,
        active_app="Mail",
        steps=[{"service": "mail", "method": "draft", "success": True}],
        standardized_messages=["Here are the launch drafts in prose without numbered headings."],
        metrics={"steps_completed": 1, "steps_total": 1},
        llm_model=None,
        is_local_model=True,
    )

    assert envelope["success"] is True
    assert envelope["outcome"] == "success"
    assert envelope["result_payload"].get("coverage") is None
