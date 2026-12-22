"""The Linux and Windows backend bundle builder's logic that does not need a build."""

import importlib.util
import sys
from pathlib import Path

import pytest


REPO_ROOT = Path(__file__).resolve().parents[5]


def _builder():
    path = REPO_ROOT / "build/scripts/build_backend_portable.py"
    spec = importlib.util.spec_from_file_location("build_backend_portable", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules["build_backend_portable"] = module
    spec.loader.exec_module(module)
    return module


def test_the_layout_matches_what_the_desktop_host_launches(tmp_path):
    builder = _builder()
    linux = builder.Layout(tmp_path / "linux", "linux")
    windows = builder.Layout(tmp_path / "windows", "windows")

    assert linux.interpreter == tmp_path / "linux/python/bin/python3"
    assert linux.site_packages == tmp_path / "linux/python/lib/python3.11/site-packages"
    assert windows.interpreter == tmp_path / "windows/python/python.exe"
    assert windows.site_packages == tmp_path / "windows/python/Lib/site-packages"
    assert linux.llama_lib == linux.site_packages / "llama_cpp" / "lib"
    assert linux.llama_vulkan == linux.site_packages / "llama_cpp" / "lib_vulkan"


def test_the_llama_build_is_portable_and_only_the_vulkan_build_enables_vulkan():
    builder = _builder()

    cpu = builder.llama_cmake_arguments("arm64", vulkan=False)
    vulkan = builder.llama_cmake_arguments("arm64", vulkan=True)

    assert "-DGGML_NATIVE=OFF" in cpu and "-DGGML_NATIVE=OFF" in vulkan
    assert "-DGGML_VULKAN=OFF" in cpu
    assert "-DGGML_VULKAN=ON" in vulkan


def test_an_x86_build_requires_avx2_so_the_library_is_fast_but_not_tuned_to_the_build_machine():
    builder = _builder()

    assert "-DGGML_AVX2=ON" in builder.llama_cmake_arguments("x86_64", vulkan=False)
    assert "AVX2" not in builder.llama_cmake_arguments("arm64", vulkan=False)


def test_identical_library_copies_collapse_into_links_and_different_files_are_kept(tmp_path):
    builder = _builder()
    (tmp_path / "libggml.so").write_bytes(b"library")
    (tmp_path / "libggml.so.0").write_bytes(b"library")
    (tmp_path / "libggml.so.0.13.1").write_bytes(b"library")
    (tmp_path / "libother.so").write_bytes(b"one")
    (tmp_path / "libother.so.0").write_bytes(b"a different one")

    builder.collapse_duplicate_libraries(tmp_path)

    assert not (tmp_path / "libggml.so").is_symlink()
    assert (tmp_path / "libggml.so.0").is_symlink() and (tmp_path / "libggml.so.0").read_bytes() == b"library"
    assert (tmp_path / "libggml.so.0.13.1").is_symlink()
    assert (tmp_path / "libggml.so.0").readlink() == Path("libggml.so")
    assert not (tmp_path / "libother.so.0").is_symlink()


def test_a_bundle_is_refused_on_a_host_it_cannot_be_built_on(tmp_path, monkeypatch, capsys):
    builder = _builder()
    monkeypatch.setattr(builder, "host_target", lambda: "linux-x64")

    code = builder.main(["--target", "win-arm64", "--output", str(tmp_path / "backend")])

    assert code == 69
    assert "cannot be cross-built" in capsys.readouterr().err
    assert not (tmp_path / "backend").exists()


def test_the_bundle_is_built_world_readable_whatever_the_operators_umask(tmp_path, monkeypatch):
    import os

    builder = _builder()
    monkeypatch.setattr(builder, "host_target", lambda: "linux-arm64")
    for step in ("install_python_runtime", "install_requirements", "install_llama_cpp", "copy_backend_source", "bundle_wake_word_models", "stage_linux_ffmpeg"):
        monkeypatch.setattr(builder, step, lambda *args, **kwargs: None)
    monkeypatch.setattr(builder, "verify_bundle", lambda layout: [])
    previous = os.umask(0o077)
    try:
        assert builder.main(["--target", "linux-arm64", "--output", str(tmp_path / "backend")]) == 0
        in_effect = os.umask(previous)
    finally:
        os.umask(previous)

    assert in_effect == 0o022


def test_a_missing_part_is_reported(tmp_path):
    builder = _builder()
    layout = builder.Layout(tmp_path, "windows")

    problems = builder.verify_bundle(layout)

    assert "the Vulkan llama.cpp build is missing" in problems
    assert "missing bin/ffmpeg.exe" in problems
    assert "missing src/api/main.py" in problems


def test_windows_ffmpeg_must_be_provided(tmp_path, monkeypatch):
    builder = _builder()
    monkeypatch.delenv("BASIL_FFMPEG_PREFIX", raising=False)

    with pytest.raises(RuntimeError, match="BASIL_FFMPEG_PREFIX"):
        builder.stage_windows_ffmpeg(builder.Layout(tmp_path, "windows"))
