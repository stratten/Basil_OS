"""The Qwen3.8 and Gemma 4 additions are opt-in, integrity-pinned, and never change a first-run default."""

import re

import pytest

from api.core.models.models_registry import get_local_reasoning_models, get_model
from api.core.models.models_registry.local_reasoning_registry import LOCAL_GGUF_MODELS, LOCAL_HF_MODELS

NEW_PAIRS = {
    "Qwen-qwen38-27b-ud-q4km": "Qwen-qwen38-27b-mlx-4bit",
    "Google-gemma4-26b-a4b-it-qat-q4_0": "Google-gemma4-26b-a4b-it-qat-mlx-4bit",
    "Google-gemma4-31b-it-qat-q4_0": "Google-gemma4-31b-it-mlx-4bit",
}


@pytest.mark.parametrize("gguf_id", sorted(NEW_PAIRS))
def test_new_gguf_entries_carry_a_sha256_and_a_pinned_hugging_face_url(gguf_id):
    cfg = LOCAL_GGUF_MODELS[gguf_id]
    assert re.fullmatch(r"[0-9a-f]{64}", cfg["sha256"])
    assert cfg["download_url"].startswith("https://huggingface.co/")
    assert cfg["download_url"].endswith(".gguf")
    assert cfg["superseded_by_mlx"] is True


@pytest.mark.parametrize("mlx_id", sorted(NEW_PAIRS.values()))
def test_new_mlx_entries_pin_a_full_revision(mlx_id):
    cfg = LOCAL_HF_MODELS[mlx_id]
    assert re.fullmatch(r"[0-9a-f]{40}", cfg["revision"])
    assert cfg["repo_url"].startswith("https://huggingface.co/mlx-community/")


def test_new_models_are_resolvable_through_the_public_registry():
    for gguf_id, mlx_id in NEW_PAIRS.items():
        assert get_model(gguf_id) is not None
        assert get_model(mlx_id) is not None
        assert gguf_id in get_local_reasoning_models()
        assert mlx_id in get_local_reasoning_models()


def test_new_models_never_become_a_recommended_or_onboarding_default():
    for model_id in [*NEW_PAIRS, *NEW_PAIRS.values()]:
        cfg = get_model(model_id)
        assert cfg["recommended"] is False
        assert cfg["recommended_for_onboarding"] is False
        assert not any(key.startswith("onboarding_") for key in cfg)


def test_gemma_entries_do_not_claim_function_calling_before_it_is_validated():
    for model_id in [
        "Google-gemma4-26b-a4b-it-qat-q4_0",
        "Google-gemma4-31b-it-qat-q4_0",
        "Google-gemma4-26b-a4b-it-qat-mlx-4bit",
        "Google-gemma4-31b-it-mlx-4bit",
    ]:
        cfg = get_model(model_id)
        assert "function_calling" not in cfg["features"]
        assert "tool_call_format" not in cfg


def test_qwen_3_8_entries_use_the_function_parameter_tag_tool_format():
    for model_id in ("Qwen-qwen38-27b-ud-q4km", "Qwen-qwen38-27b-mlx-4bit"):
        cfg = get_model(model_id)
        assert cfg["tool_call_format"] == "function_parameter_tags"
        assert "function_calling" in cfg["features"]


def test_mlx_31b_display_name_does_not_claim_qat():
    assert "QAT" not in LOCAL_HF_MODELS["Google-gemma4-31b-it-mlx-4bit"]["display_name"]
