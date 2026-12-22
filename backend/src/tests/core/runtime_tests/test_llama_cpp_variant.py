from pathlib import Path

import pytest

from api.core.runtime import llama_cpp_variant as variant

GIB = 1 << 30


def _device(name="Vulkan0", description="NVIDIA GeForce RTX 4070", device_type=1, total=12 * GIB):
    return {"name": name, "description": description, "type": device_type, "free_bytes": total, "total_bytes": total}


def _package_with_vulkan_build(tmp_path: Path) -> Path:
    (tmp_path / "lib_vulkan").mkdir()
    return tmp_path


def _choose(tmp_path, probed, environment=None, platform="linux", with_vulkan_build=True):
    package = _package_with_vulkan_build(tmp_path) if with_vulkan_build else tmp_path
    return variant.choose_llama_cpp_variant(
        environment=environment or {},
        platform=platform,
        package_folder=package,
        probe=lambda folder: probed,
    )


def test_macos_is_left_alone(tmp_path):
    choice = _choose(tmp_path, {"devices": [_device()]}, platform="darwin")
    assert choice.backend == "native"
    assert choice.library_folder is None


def test_a_real_gpu_selects_the_vulkan_build(tmp_path):
    choice = _choose(tmp_path, {"devices": [_device(name="CPU", description="CPU", device_type=0, total=32 * GIB), _device()]})
    assert choice.backend == "vulkan"
    assert choice.library_folder == tmp_path / "lib_vulkan"
    assert choice.device.description == "NVIDIA GeForce RTX 4070"
    assert choice.device.memory_bytes == 12 * GIB
    assert choice.device.integrated is False


def test_a_software_renderer_is_not_a_gpu(tmp_path):
    choice = _choose(tmp_path, {"devices": [_device(description="llvmpipe (LLVM 21.1.8, 128 bits)", total=6 * GIB)]})
    assert choice.backend == "cpu"
    assert "software renderers" in choice.reason


@pytest.mark.parametrize("description", ["Mesa llvmpipe", "SwiftShader Device (Subzero)", "lavapipe", "llvmpipe"])
def test_every_known_software_renderer_is_refused(tmp_path, description):
    assert variant.real_gpu_devices({"devices": [_device(description=description)]}) == []


def test_a_cpu_class_device_or_a_non_vulkan_device_is_not_a_gpu():
    assert variant.real_gpu_devices({"devices": [_device(device_type=0)]}) == []
    assert variant.real_gpu_devices({"devices": [_device(name="CUDA0")]}) == []
    assert variant.real_gpu_devices({"devices": [_device(total=0)]}) == []


def test_malformed_probe_entries_are_skipped():
    assert variant.real_gpu_devices({"devices": ["nonsense", None, 3, {}]}) == []
    assert variant.real_gpu_devices({}) == []


def test_a_discrete_gpu_beats_a_larger_integrated_one():
    devices = variant.real_gpu_devices(
        {"devices": [_device(name="Vulkan0", description="AMD Radeon Graphics (integrated)", device_type=2, total=24 * GIB), _device(name="Vulkan1", total=8 * GIB)]}
    )
    assert variant.best_gpu(devices).name == "Vulkan1"
    assert variant.best_gpu([]) is None


def test_the_cpu_build_is_used_when_the_probe_fails(tmp_path):
    choice = _choose(tmp_path, None)
    assert choice.backend == "cpu"
    assert "could not be probed" in choice.reason


def test_the_cpu_build_is_used_when_the_bundle_has_no_vulkan_build(tmp_path):
    choice = _choose(tmp_path, {"devices": [_device()]}, with_vulkan_build=False)
    assert choice.backend == "cpu"
    assert "no Vulkan build" in choice.reason


def test_the_user_can_force_the_cpu_build(tmp_path):
    choice = _choose(tmp_path, {"devices": [_device()]}, environment={"BASIL_LLAMA_BACKEND": " CPU "})
    assert choice.backend == "cpu"


def test_an_explicit_library_path_is_respected(tmp_path):
    choice = _choose(tmp_path, {"devices": [_device()]}, environment={"LLAMA_CPP_LIB_PATH": "/somewhere/else"})
    assert choice.backend == "unmanaged"
    assert choice.library_folder == Path("/somewhere/else")


def test_applying_a_gpu_choice_sets_the_library_path_and_describes_the_device(tmp_path):
    environment = {}
    package = _package_with_vulkan_build(tmp_path)
    variant.apply_llama_cpp_variant(environment, platform="linux", package_folder=package, probe=lambda folder: {"devices": [_device()]})
    assert environment["LLAMA_CPP_LIB_PATH"] == str(package / "lib_vulkan")
    assert environment["BASIL_LLAMA_GPU_BACKEND"] == "vulkan"
    gpu = variant.selected_gpu_from_environment(environment)
    assert gpu.description == "NVIDIA GeForce RTX 4070"
    assert gpu.memory_bytes == 12 * GIB


def test_applying_a_cpu_choice_clears_a_stale_gpu_description(tmp_path):
    environment = {"BASIL_LLAMA_GPU_BACKEND": "vulkan", "BASIL_LLAMA_GPU_MEMORY_BYTES": "1", "BASIL_LLAMA_GPU_NAME": "old"}
    variant.apply_llama_cpp_variant(environment, platform="linux", package_folder=_package_with_vulkan_build(tmp_path), probe=lambda folder: None)
    assert "LLAMA_CPP_LIB_PATH" not in environment
    assert variant.selected_gpu_from_environment(environment) is None


def test_the_decision_and_its_reason_are_recorded_for_the_log(tmp_path):
    gpu_environment = {}
    cpu_environment = {}
    package = _package_with_vulkan_build(tmp_path)

    variant.apply_llama_cpp_variant(gpu_environment, platform="linux", package_folder=package, probe=lambda folder: {"devices": [_device()]})
    variant.apply_llama_cpp_variant(cpu_environment, platform="linux", package_folder=package, probe=lambda folder: None)

    assert variant.variant_summary_from_environment(gpu_environment).startswith("vulkan: ")
    assert variant.variant_summary_from_environment(cpu_environment).startswith("cpu: ")
    assert variant.variant_summary_from_environment({}) is None


def test_a_garbled_environment_description_is_not_a_gpu():
    assert variant.selected_gpu_from_environment({"BASIL_LLAMA_GPU_BACKEND": "vulkan", "BASIL_LLAMA_GPU_MEMORY_BYTES": "lots"}) is None
    assert variant.selected_gpu_from_environment({"BASIL_LLAMA_GPU_BACKEND": "vulkan", "BASIL_LLAMA_GPU_MEMORY_BYTES": "0"}) is None
    assert variant.selected_gpu_from_environment({}) is None


def test_the_probe_runner_survives_a_missing_interpreter(monkeypatch):
    def refuse(*args, **kwargs):
        raise FileNotFoundError("no interpreter")

    monkeypatch.setattr(variant.subprocess, "run", refuse)
    assert variant.run_vulkan_probe(Path("/nowhere")) is None


def test_the_probe_runner_reads_the_last_line_of_a_noisy_run(monkeypatch):
    class _Completed:
        returncode = 0
        stdout = 'driver chatter\n{"devices": []}\n'
        stderr = ""

    monkeypatch.setattr(variant.subprocess, "run", lambda *args, **kwargs: _Completed())
    assert variant.run_vulkan_probe(Path("/nowhere")) == {"devices": []}


def test_the_probe_runner_rejects_garbage_and_failures(monkeypatch):
    class _Garbage:
        returncode = 0
        stdout = "not json"
        stderr = ""

    class _Failed:
        returncode = 139
        stdout = ""
        stderr = "segmentation fault"

    monkeypatch.setattr(variant.subprocess, "run", lambda *args, **kwargs: _Garbage())
    assert variant.run_vulkan_probe(Path("/nowhere")) is None
    monkeypatch.setattr(variant.subprocess, "run", lambda *args, **kwargs: _Failed())
    assert variant.run_vulkan_probe(Path("/nowhere")) is None
