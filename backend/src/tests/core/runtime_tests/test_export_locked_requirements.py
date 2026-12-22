"""The per-platform requirements the Windows and Linux backend bundles install."""

import importlib.util
import sys
import tomllib
from pathlib import Path

import pytest


REPO_ROOT = Path(__file__).resolve().parents[5]


def _exporter():
    path = REPO_ROOT / "build/scripts/export_locked_requirements.py"
    spec = importlib.util.spec_from_file_location("export_locked_requirements", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules["export_locked_requirements"] = module
    spec.loader.exec_module(module)
    return module


def _lock(*packages):
    return {"package": list(packages)}


def _package(name, version="1.0", markers=None, groups=("main",), source=None):
    package = {"name": name, "version": version, "groups": list(groups)}
    if markers:
        package["markers"] = markers
    if source:
        package["source"] = source
    return package


def test_a_package_with_no_marker_is_listed_for_every_target():
    exporter = _exporter()
    lock = _lock(_package("requests", "2.0"))

    for platform_name, machine in exporter.TARGET_ENVIRONMENTS:
        assert exporter.locked_requirements(lock, platform_name, machine) == ["requests==2.0"]


def test_markers_choose_the_packages_for_each_operating_system():
    exporter = _exporter()
    lock = _lock(
        _package("mlx", markers='sys_platform == "darwin" and platform_machine == "arm64"'),
        _package("pywin32", markers='sys_platform == "win32"'),
        _package("evdev", markers='"linux" in sys_platform'),
    )

    assert exporter.locked_requirements(lock, "macos", "arm64") == ["mlx==1.0"]
    assert exporter.locked_requirements(lock, "windows", "x86_64") == ["pywin32==1.0"]
    assert exporter.locked_requirements(lock, "linux", "arm64") == ["evdev==1.0"]


def test_linux_arm_reports_the_machine_name_pip_sees():
    exporter = _exporter()
    lock = _lock(_package("only-x64", markers='platform_machine == "x86_64"'), _package("only-arm", markers='platform_machine == "aarch64"'))

    assert exporter.locked_requirements(lock, "linux", "arm64") == ["only-arm==1.0"]
    assert exporter.locked_requirements(lock, "linux", "x86_64") == ["only-x64==1.0"]


def test_development_only_packages_are_left_out():
    exporter = _exporter()
    lock = _lock(_package("pytest", groups=("dev",)), _package("fastapi"))

    assert exporter.locked_requirements(lock, "linux", "arm64") == ["fastapi==1.0"]


def test_excluded_names_and_prefixes_are_left_out_whatever_their_spelling():
    exporter = _exporter()
    lock = _lock(_package("llama_cpp_python"), _package("nvidia-cudnn-cu12"), _package("nvidia-nccl-cu12"), _package("triton"), _package("fastapi"))

    lines = exporter.locked_requirements(lock, "linux", "x86_64", excluded_names=["llama-cpp-python", "triton"], excluded_prefixes=["nvidia-"])

    assert lines == ["fastapi==1.0"]


def test_url_and_git_sources_keep_their_location():
    exporter = _exporter()
    lock = _lock(
        _package("model", "3.8.0", source={"type": "url", "url": "https://example.test/model.whl"}),
        _package("vendored", "0.1", source={"type": "git", "url": "https://example.test/vendored.git", "resolved_reference": "abc123"}),
    )

    assert exporter.locked_requirements(lock, "windows", "arm64") == [
        "model @ https://example.test/model.whl",
        "vendored @ git+https://example.test/vendored.git@abc123",
    ]


def test_an_unsupported_target_is_refused():
    exporter = _exporter()

    with pytest.raises(ValueError, match="No backend bundle"):
        exporter.locked_requirements(_lock(), "linux", "riscv")


def test_the_repository_lock_gives_each_platform_only_its_own_native_packages():
    exporter = _exporter()
    with (REPO_ROOT / "poetry.lock").open("rb") as lock_file:
        lock = tomllib.load(lock_file)

    def names(platform_name, machine):
        return {line.split("==")[0].split(" @ ")[0].lower() for line in exporter.locked_requirements(lock, platform_name, machine, excluded_names=["llama-cpp-python"])}

    macos = names("macos", "arm64")
    linux = names("linux", "arm64")
    windows = names("windows", "x86_64")

    assert "mlx" in macos and "mlx" not in linux and "mlx" not in windows
    assert "pywin32" in windows and "pywin32" not in linux and "pywin32" not in macos
    assert "evdev" in linux and "evdev" not in windows
    assert "llama-cpp-python" not in linux
    assert "fastapi" in macos and "fastapi" in linux and "fastapi" in windows
