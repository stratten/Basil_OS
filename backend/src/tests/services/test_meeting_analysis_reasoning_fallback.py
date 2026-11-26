"""Tests for MeetingAnalyzer's one-time local fallback retry when the preferred
reasoning model is completely unreachable before any analysis mode has succeeded."""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from api.services.whisper_live_core.post_processing.meeting_analyzer import MeetingAnalyzer
from api.services.whisper_live_core.post_processing.meeting_analysis_models import AnalysisMode
from api.core.models.model_types import ModelCapability


def _make_analyzer(model) -> MeetingAnalyzer:
    analyzer = MeetingAnalyzer.__new__(MeetingAnalyzer)
    analyzer.meeting_id = "meeting-1"
    analyzer.model_id = None
    analyzer.prompt_builder = MagicMock()
    analyzer.transcript = {}
    analyzer.metadata = None
    analyzer._identity_block = None
    analyzer._capability_digest = None
    analyzer.model = model
    analyzer._structured_output_enforcement = {}
    analyzer._safety_omissions = []
    analyzer._any_mode_succeeded = False
    analyzer.fallback_model_used = None
    return analyzer


@pytest.mark.asyncio
async def test_analyze_mode_retries_local_fallback_on_unreachable_model():
    primary_model = AsyncMock()
    analyzer = _make_analyzer(primary_model)

    fallback_model = AsyncMock()
    fallback_model.model_name = "local-fallback-model"

    call_count = {"n": 0}

    async def fake_analyze_mode(*, model, **kwargs):
        call_count["n"] += 1
        if model is primary_model:
            raise ConnectionError("nodename nor servname provided, or not known")
        assert model is fallback_model
        return "mode result from local fallback"

    mock_executor = MagicMock()
    mock_executor.analyze_mode = AsyncMock(side_effect=fake_analyze_mode)
    mock_executor.safety_omissions = []
    mock_executor.enforcement_modes = set()

    mock_model_usage_service = MagicMock()
    mock_model_usage_service.get_designated_local_fallback_model = AsyncMock(return_value=fallback_model)

    with patch(
        "api.services.whisper_live_core.post_processing.meeting_analyzer.MeetingAnalysisExecutor",
        return_value=mock_executor,
    ), patch(
        "api.services.whisper_live_core.post_processing.meeting_analyzer.ModelUsageService",
        return_value=mock_model_usage_service,
    ):
        result = await analyzer._analyze_mode(mode=AnalysisMode.SUMMARY, custom_instructions=None)

    assert result == "mode result from local fallback"
    assert analyzer.fallback_model_used == "local-fallback-model"
    assert analyzer.model is fallback_model
    assert analyzer._any_mode_succeeded is True
    assert call_count["n"] == 2
    mock_model_usage_service.get_designated_local_fallback_model.assert_awaited_once_with(
        {ModelCapability.REASONING}
    )


@pytest.mark.asyncio
async def test_analyze_mode_does_not_fallback_once_a_prior_mode_succeeded():
    primary_model = AsyncMock()
    analyzer = _make_analyzer(primary_model)
    analyzer._any_mode_succeeded = True  # a prior mode already produced a result this run

    original_error = ConnectionError("nodename nor servname provided, or not known")
    mock_executor = MagicMock()
    mock_executor.analyze_mode = AsyncMock(side_effect=original_error)
    mock_executor.safety_omissions = []
    mock_executor.enforcement_modes = set()

    mock_model_usage_service = MagicMock()
    mock_model_usage_service.get_designated_local_fallback_model = AsyncMock()

    with patch(
        "api.services.whisper_live_core.post_processing.meeting_analyzer.MeetingAnalysisExecutor",
        return_value=mock_executor,
    ), patch(
        "api.services.whisper_live_core.post_processing.meeting_analyzer.ModelUsageService",
        return_value=mock_model_usage_service,
    ):
        with pytest.raises(RuntimeError):
            await analyzer._analyze_mode(mode=AnalysisMode.SUMMARY, custom_instructions=None)

    mock_model_usage_service.get_designated_local_fallback_model.assert_not_awaited()
    assert analyzer.model is primary_model
    assert analyzer.fallback_model_used is None


class _PathOnlyLocalModel:
    """Like LlamaCppModel: built from a path, so it has neither model_name nor name."""

    def __init__(self) -> None:
        self.model_path = "/models/local-fallback.gguf"


@pytest.mark.asyncio
async def test_a_local_fallback_model_with_no_model_name_does_not_crash_the_switch(monkeypatch):
    from api.services.whisper_live_core.post_processing import meeting_analyzer as analyzer_module

    primary_model = AsyncMock()
    analyzer = _make_analyzer(primary_model)
    fallback_model = _PathOnlyLocalModel()
    monkeypatch.setattr(analyzer_module, "resolve_runtime_model_profile", lambda model: MagicMock(model_id="local-fallback-7b"))

    async def fake_analyze_mode(*, model, **kwargs):
        if model is primary_model:
            raise ConnectionError("Structured generation failed: APITimeoutError: Request timed out.")
        assert model is fallback_model
        return "mode result from local fallback"

    mock_executor = MagicMock()
    mock_executor.analyze_mode = AsyncMock(side_effect=fake_analyze_mode)
    mock_executor.safety_omissions = []
    mock_executor.enforcement_modes = set()
    service = MagicMock()
    service.get_designated_local_fallback_model = AsyncMock(return_value=fallback_model)

    with patch.object(analyzer_module, "MeetingAnalysisExecutor", return_value=mock_executor), patch.object(analyzer_module, "ModelUsageService", return_value=service):
        result = await analyzer._analyze_mode(mode=AnalysisMode.SUMMARY, custom_instructions=None)

    assert result == "mode result from local fallback"
    assert analyzer.model is fallback_model
    assert analyzer.fallback_model_used == "local-fallback-7b"


def test_the_model_display_id_prefers_the_name_then_the_profile_then_the_class(monkeypatch):
    from api.services.whisper_live_core.post_processing import meeting_analyzer as analyzer_module

    named = MagicMock()
    named.model_name = "named-model"
    assert MeetingAnalyzer._model_display_id(named) == "named-model"

    monkeypatch.setattr(analyzer_module, "resolve_runtime_model_profile", lambda model: MagicMock(model_id="from-profile"))
    assert MeetingAnalyzer._model_display_id(_PathOnlyLocalModel()) == "from-profile"

    def broken(_model):
        raise RuntimeError("no profile")

    monkeypatch.setattr(analyzer_module, "resolve_runtime_model_profile", broken)
    assert MeetingAnalyzer._model_display_id(_PathOnlyLocalModel()) == "_PathOnlyLocalModel"


def test_a_failure_raised_while_handling_a_timeout_still_reports_the_timeout():
    from api.core.models.model_invocation import StructuredModelOutputError

    timeout = StructuredModelOutputError("Structured generation failed for model=claude: APITimeoutError: Request timed out.", category="transient", retryable=True)
    try:
        try:
            raise timeout
        except StructuredModelOutputError:
            raise AttributeError("'LlamaCppModel' object has no attribute 'model_name'")
    except AttributeError as crash:
        wrapper = RuntimeError("Meeting analysis mode summary failed; refusing to save an incomplete analysis.")
        wrapper.__cause__ = crash

    failure = MeetingAnalyzer._build_mode_failure(AnalysisMode.SUMMARY, wrapper)

    assert (failure.category, failure.retryable) == ("transient", True)
    assert "APITimeoutError" in failure.message and "refusing to save" not in failure.message


def test_an_unclassified_failure_reports_its_deepest_cause_not_the_generic_wrapper():
    root = ValueError("bad transcript segment")
    wrapper = RuntimeError("Meeting analysis mode summary failed; refusing to save an incomplete analysis.")
    wrapper.__cause__ = root

    failure = MeetingAnalyzer._build_mode_failure(AnalysisMode.SUMMARY, wrapper)

    assert failure.category == "internal" and failure.retryable is False
    assert failure.message == "ValueError: bad transcript segment"


def test_a_plain_unclassified_failure_keeps_its_own_message_and_a_loop_in_the_chain_ends():
    plain = RuntimeError("malformed structured output")
    assert MeetingAnalyzer._build_mode_failure(AnalysisMode.SUMMARY, plain).message == "malformed structured output"

    first, second = RuntimeError("first"), RuntimeError("second")
    first.__cause__, second.__cause__ = second, first
    assert MeetingAnalyzer._build_mode_failure(AnalysisMode.SUMMARY, first).category == "internal"
    assert len(MeetingAnalyzer._error_chain(first)) == 2


def test_a_very_long_internal_failure_message_is_cut():
    failure = MeetingAnalyzer._build_mode_failure(AnalysisMode.SUMMARY, RuntimeError("x" * 5000))

    assert len(failure.message) == 500
