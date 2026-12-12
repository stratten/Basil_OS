"""The live-memory preflight that decides whether a local model loads, shrinks, or is refused."""

from types import SimpleNamespace

import pytest

from api.core.models import loaded_models
from api.core.models.reasoning import llama_cpp_model
from api.core.runtime.live_memory import LiveMemory, MemoryConsumer
from api.core.runtime.local_model_memory_preflight import (
    LocalModelMemoryError,
    assess_local_model_load,
    hardware_profile_for_preflight,
)


def memory(available_gb: float, total_gb: float = 16.0):
    return lambda: LiveMemory(total_gb=total_gb, available_gb=available_gb, used_percent=50.0)


def consumers():
    return [MemoryConsumer(name="Chrome", memory_gb=4.2), MemoryConsumer(name="Xcode", memory_gb=3.1)]


def assess(available_gb: float, weights_gb: float = 6.0, budget: int = 12, resident_gb: float = 0.0):
    return assess_local_model_load(
        model_name="Qwen test",
        weights_gb=weights_gb,
        static_budget_gb=budget,
        resident_gb=resident_gb,
        read_memory=memory(available_gb),
        read_consumers=consumers,
    )


def test_plenty_of_free_memory_loads_as_planned():
    result = assess(available_gb=14.0)
    assert result.verdict == "fits"
    assert result.usable_budget_gb is None


def test_less_free_memory_than_planned_shrinks_to_the_live_budget():
    result = assess(available_gb=9.5)
    assert result.verdict == "shrink"
    assert result.usable_budget_gb == 8
    assert "9.5 GB" in result.message


def test_the_shrunk_budget_never_drops_below_the_weights_plus_working_memory():
    result = assess(available_gb=7.2, weights_gb=6.0)
    assert result.verdict == "shrink"
    assert result.usable_budget_gb == 7


def test_not_enough_for_the_weights_is_refused_with_cause_and_fix():
    result = assess(available_gb=5.0, resident_gb=2.5)
    assert result.verdict == "refuse"
    assert "not enough free memory" in result.message
    assert "Qwen test" in result.message
    assert "5.0 GB free" in result.message
    assert "Chrome (4.2 GB)" in result.message
    assert "2.5 GB for models it already loaded" in result.message
    assert "smaller model or an API model" in result.message


def test_a_memory_reading_that_fails_never_blocks_a_load():
    result = assess_local_model_load(model_name="m", weights_gb=6.0, static_budget_gb=12, read_memory=lambda: None)
    assert result.verdict == "fits"


def test_the_environment_switch_turns_the_preflight_off(monkeypatch):
    monkeypatch.setenv("BASIL_MEMORY_PREFLIGHT", "off")
    assert assess(available_gb=1.0).verdict == "fits"


def test_a_shrink_replaces_only_the_memory_budget():
    from dataclasses import make_dataclass

    Profile = make_dataclass("Profile", [("local_model_memory_budget_gb", int), ("cpu_count", int)], frozen=True)
    original = Profile(12, 8)
    shrunk = hardware_profile_for_preflight(original, assess(available_gb=9.5))
    assert shrunk.local_model_memory_budget_gb == 8
    assert shrunk.cpu_count == 8
    assert hardware_profile_for_preflight(original, assess(available_gb=14.0)) is original


def test_a_refused_llama_load_raises_the_typed_error_and_leaves_the_model_in_error(tmp_path, monkeypatch):
    model_file = tmp_path / "Big-Model.gguf"
    model_file.write_bytes(b"x")
    monkeypatch.setattr(
        llama_cpp_model,
        "assess_local_model_load",
        lambda **kwargs: assess_local_model_load(**kwargs, read_memory=memory(0.5), read_consumers=consumers),
    )
    model = llama_cpp_model.LlamaCppModel.__new__(llama_cpp_model.LlamaCppModel)
    model.model_path = model_file
    model.hardware_profile = SimpleNamespace(local_model_memory_budget_gb=12)
    with pytest.raises(LocalModelMemoryError) as caught:
        model._preflight_memory(6 * (1 << 30))
    assert "not enough free memory" in str(caught.value)
    assert caught.value.preflight.verdict == "refuse"


def test_loaded_models_lists_both_engines_and_unloads_by_key(tmp_path, monkeypatch):
    gguf = tmp_path / "A.gguf"
    gguf.write_bytes(b"x" * 1024)
    from api.core.models.reasoning import mlx_model

    folder = tmp_path / "mlx-model"
    folder.mkdir()
    (folder / "weights.safetensors").write_bytes(b"y" * 4096)
    closed = []

    class Native:
        def n_ctx(self):
            return 8192

        def close(self):
            closed.append(True)

    monkeypatch.setitem(llama_cpp_model._MODEL_CACHE, str(gguf), Native())
    monkeypatch.setitem(mlx_model._MLX_ENGINE_CACHE, str(folder), Native())

    listed = {model.cache_key: model for model in loaded_models.list_loaded_models()}
    assert listed[str(gguf)].engine == "llama_cpp"
    assert listed[str(gguf)].name == "A"
    assert listed[str(gguf)].context_tokens == 8192
    assert listed[str(folder)].engine == "mlx"
    assert listed[str(folder)].name == "mlx-model"

    assert loaded_models.unload_loaded_model(str(gguf)) is True
    assert loaded_models.unload_loaded_model(str(folder)) is True
    assert loaded_models.unload_loaded_model(str(gguf)) is False
    assert closed == [True, True]
    assert str(gguf) not in llama_cpp_model._MODEL_CACHE
    assert str(folder) not in mlx_model._MLX_ENGINE_CACHE


def test_the_refusal_is_a_memory_failure_that_task_and_setup_surfaces_already_explain():
    from api.core.models.reasoning.local_model_failure import LocalModelFailureKind, find_local_model_failure

    refusal = assess(available_gb=5.0)
    error = LocalModelMemoryError(refusal, "Qwen test")
    wrapped = RuntimeError("workflow step failed")
    wrapped.__cause__ = error

    found = find_local_model_failure(wrapped)
    assert found is error
    assert found.kind is LocalModelFailureKind.MEMORY
    assert str(found) == refusal.message
