"""The cloud catalog's recommended and default models come only from registry flags, so a refresh must move every flag together and keep retired ids out of the registry."""

import pytest

from api.core.models.models_registry import (
    PROVIDER_ANTHROPIC,
    PROVIDER_GOOGLE,
    PROVIDER_OPENAI,
    get_default_enabled_for_provider,
    get_model,
)
from api.core.models.models_registry.cloud_reasoning_registry import CLOUD_REASONING_MODELS
from api.core.models.preference_models.migrations import RETIRED_CLOUD_MODEL_REPLACEMENTS


def _flagged(provider: str, flag: str) -> list[str]:
    return [
        model_id
        for model_id, cfg in CLOUD_REASONING_MODELS.items()
        if cfg.get("provider") == provider and cfg.get(flag) is True
    ]


def test_openai_recommendation_and_onboarding_flags_point_at_gpt_6_2_sol():
    assert _flagged(PROVIDER_OPENAI, "recommended") == ["gpt-6.2-sol"]
    assert _flagged(PROVIDER_OPENAI, "recommended_for_onboarding") == ["gpt-6.2-sol"]
    assert _flagged(PROVIDER_OPENAI, "default_enabled") == ["gpt-6.2-sol"]


def test_google_recommendation_points_at_neon_and_onboarding_stays_on_flash():
    assert _flagged(PROVIDER_GOOGLE, "recommended") == ["gemini-4-neon"]
    assert _flagged(PROVIDER_GOOGLE, "default_enabled") == ["gemini-4-neon"]
    assert _flagged(PROVIDER_GOOGLE, "recommended_for_onboarding") == ["gemini-3.8-flash"]


def test_anthropic_defaults_are_unchanged_by_the_fable_5_2_addition():
    assert _flagged(PROVIDER_ANTHROPIC, "recommended") == ["claude-sonnet-5-5"]
    assert _flagged(PROVIDER_ANTHROPIC, "default_enabled") == ["claude-sonnet-5-5"]


def test_default_enabled_maps_cover_every_new_model():
    openai = get_default_enabled_for_provider(PROVIDER_OPENAI)
    google = get_default_enabled_for_provider(PROVIDER_GOOGLE)
    anthropic = get_default_enabled_for_provider(PROVIDER_ANTHROPIC)
    for model_id in ("gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra"):
        assert model_id in openai
    for model_id in ("gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"):
        assert model_id in google
    assert "claude-fable-5-2" in anthropic


def test_gemini_4_argon_is_retired_and_migrates_to_neon():
    assert "gemini-4-argon" not in CLOUD_REASONING_MODELS
    assert RETIRED_CLOUD_MODEL_REPLACEMENTS["gemini-4-argon"] == "gemini-4-neon"
    assert RETIRED_CLOUD_MODEL_REPLACEMENTS["gemini-4-argon"] in CLOUD_REASONING_MODELS


@pytest.mark.parametrize("model_id", ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"])
def test_gemini_4_models_follow_the_provider_thinking_contract(model_id):
    thinking = get_model(model_id)["feature_config"]["thinking"]
    assert "minimal" not in thinking["levels"]
    assert thinking["default"] == "medium"
    assert thinking["default"] in thinking["levels"]
    assert get_model(model_id)["context_window"] == 1048576


def test_gpt_6_2_sol_and_6_3_astra_reject_none_and_gpt_6_1_terra_accepts_it():
    for model_id in ("gpt-6.2-sol", "gpt-6.3-astra"):
        assert "none" not in get_model(model_id)["feature_config"]["reasoning_effort"]["levels"]
    assert "none" in get_model("gpt-6.1-terra")["feature_config"]["reasoning_effort"]["levels"]


def test_removed_models_were_not_pruned_by_the_additive_refresh():
    for model_id in ("gpt-6-astra", "gpt-6-sol", "gpt-6.1-sol", "gpt-5.6-terra", "claude-fable-5-1", "gemini-3.1-pro-preview"):
        assert model_id in CLOUD_REASONING_MODELS, model_id
