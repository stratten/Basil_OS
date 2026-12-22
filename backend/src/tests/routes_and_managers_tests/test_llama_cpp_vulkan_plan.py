"""How the Vulkan graphics processor chosen at startup reaches the llama.cpp load plan."""

from __future__ import annotations

import platform

import pytest

from api.core.models.gpu_manager import GPUManager
from api.core.runtime import llama_cpp_variant as variant
from api.core.runtime.hardware_capability_service import HardwareCapabilityProfile
from api.core.runtime.llama_cpp_load_plan import build_llama_cpp_load_plan


pytestmark = pytest.mark.use_temp_home

GIBIBYTE = 1 << 30


def _vulkan_profile(gpu_memory_bytes):
    return HardwareCapabilityProfile(
        platform="Linux",
        machine="x86_64",
        total_ram_gb=32,
        is_apple_silicon=False,
        chip_label=None,
        memory_tier="high",
        local_model_memory_budget_gb=20,
        cpu_count=8,
        gpu_available=True,
        gpu_backend="vulkan",
        recommended_gpu_layers=-1,
        memory_optimizations={},
        recommended_threads=6,
        gpu_name="Test GPU",
        gpu_memory_bytes=gpu_memory_bytes,
    )


def _plan(profile, model_bytes=5 * GIBIBYTE):
    return build_llama_cpp_load_plan(
        hardware_profile=profile,
        registry_config={"context_window": 8192},
        gguf_context_window=8192,
        model_bytes=model_bytes,
        kv_bytes_per_token=128 * 1024,
    )


def test_a_model_that_fits_in_gpu_memory_is_offloaded_whole():
    plan = _plan(_vulkan_profile(16 * GIBIBYTE))

    assert plan.n_gpu_layers == -1
    assert plan.fallback_reasons == []


def test_a_model_larger_than_gpu_memory_stays_on_the_cpu_with_a_reason():
    plan = _plan(_vulkan_profile(4 * GIBIBYTE))

    assert plan.n_gpu_layers == 0
    assert any("Test GPU" in reason and "CPU" in reason for reason in plan.fallback_reasons)


def test_the_gpu_is_never_filled_to_the_brim():
    # 5 GiB of weights plus about 1.4 GiB of cache and compute buffers is 6.4 GiB, which a 7 GiB card (5.95 GiB usable) cannot take.
    plan = _plan(_vulkan_profile(7 * GIBIBYTE))

    assert plan.n_gpu_layers == 0


def test_an_unknown_model_size_stays_on_the_cpu():
    plan = _plan(_vulkan_profile(16 * GIBIBYTE), model_bytes=None)

    assert plan.n_gpu_layers == 0
    assert any("unknown" in reason for reason in plan.fallback_reasons)


def test_unknown_gpu_memory_stays_on_the_cpu():
    plan = _plan(_vulkan_profile(None))

    assert plan.n_gpu_layers == 0


@pytest.mark.skipif(platform.system() == "Darwin" and platform.machine() == "arm64", reason="Apple Silicon always reports Metal")
def test_the_gpu_manager_reports_the_gpu_the_backend_selected(monkeypatch):
    monkeypatch.setenv(variant.SELECTED_BACKEND_VARIABLE, "vulkan")
    monkeypatch.setenv(variant.SELECTED_NAME_VARIABLE, "Test GPU")
    monkeypatch.setenv(variant.SELECTED_MEMORY_VARIABLE, str(8 * GIBIBYTE))
    monkeypatch.setenv(variant.SELECTED_INTEGRATED_VARIABLE, "0")

    capabilities = GPUManager().capabilities

    assert capabilities["available"] is True
    assert capabilities["backend"] == "vulkan"
    assert capabilities["memory_bytes"] == 8 * GIBIBYTE
    assert capabilities["device_name"] == "Test GPU"


@pytest.mark.skipif(platform.system() == "Darwin" and platform.machine() == "arm64", reason="Apple Silicon always reports Metal")
def test_the_gpu_manager_reports_no_gpu_when_the_cpu_build_is_in_use(monkeypatch):
    monkeypatch.delenv(variant.SELECTED_BACKEND_VARIABLE, raising=False)

    capabilities = GPUManager().capabilities

    assert capabilities["available"] is False
    assert capabilities["backend"] is None
