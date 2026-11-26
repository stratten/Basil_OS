"""Tests for the registry-driven OpenAI reasoning summary request."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock, patch

from api.core.models.base_model import ModelState
from api.core.models.model_types import ModelCapability
from api.core.models.models_registry import get_reasoning_summary_default
from api.core.models.reasoning.openai_model import OpenAIModel
from api.services.agent_processing.lifecycle.execution_graph.agent_executor_factory import (
    create_langchain_llm,
)


def _openai_coordinator(model_name: str) -> MagicMock:
    model = OpenAIModel(Path("/tmp"), {ModelCapability.REASONING})
    model.state = ModelState.READY
    model.api_key = "sk-test"
    model.model_name = model_name
    coordinator = MagicMock()
    coordinator._llm_model = model
    return coordinator


def _registry_entry(summary):
    reasoning_effort = {"levels": ["low", "medium", "high"], "default": "medium"}
    if summary is not None:
        reasoning_effort["summary"] = summary
    return {"feature_config": {"reasoning_effort": reasoning_effort}}


def test_no_registry_model_requests_a_reasoning_summary_until_it_is_confirmed_live():
    from api.core.models.models_registry.cloud_reasoning_registry import CLOUD_REASONING_MODELS

    opted_in = [
        model_id
        for model_id in CLOUD_REASONING_MODELS
        if get_reasoning_summary_default(model_id) is not None
    ]
    assert opted_in == []


def test_reasoning_summary_default_reads_only_valid_modes():
    for mode in ("auto", "concise", "detailed"):
        with patch("api.core.models.models_registry.schema.get_model", return_value=_registry_entry(mode)):
            assert get_reasoning_summary_default("hypothetical") == mode
    for invalid in (None, "", "verbose", 3):
        with patch("api.core.models.models_registry.schema.get_model", return_value=_registry_entry(invalid)):
            assert get_reasoning_summary_default("hypothetical") is None
    with patch("api.core.models.models_registry.schema.get_model", return_value=None):
        assert get_reasoning_summary_default("unknown-model") is None


def test_langchain_openai_request_includes_the_summary_only_for_an_opted_in_model():
    coordinator = _openai_coordinator("gpt-5.4-mini")

    with patch("langchain_openai.ChatOpenAI") as ctor:
        ctor.return_value = MagicMock(name="ChatOpenAI")
        create_langchain_llm(coordinator)
        assert ctor.call_args.kwargs["reasoning"] == {"effort": "medium"}

    with patch(
        "api.services.agent_processing.lifecycle.execution_graph.agent_executor_factory.get_reasoning_summary_default",
        return_value="auto",
    ), patch("langchain_openai.ChatOpenAI") as ctor:
        ctor.return_value = MagicMock(name="ChatOpenAI")
        create_langchain_llm(coordinator)
        kwargs = ctor.call_args.kwargs
        assert kwargs["reasoning"] == {"effort": "medium", "summary": "auto"}
        assert kwargs["use_responses_api"] is True
        assert kwargs["streaming"] is True
