"""FFmpeg is found from the environment, the backend's bin folder, or PATH, on every platform."""

import os
import stat
import sys

import pytest

from api.core.runtime import ffmpeg_locator


@pytest.fixture(autouse=True)
def fresh_lookup(monkeypatch):
    monkeypatch.delenv("BASIL_FFMPEG_PREFIX", raising=False)
    ffmpeg_locator.resolve_ffmpeg_command.cache_clear()
    yield
    ffmpeg_locator.resolve_ffmpeg_command.cache_clear()


def _make_executable(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\nexit 0\n")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return str(path)


def test_the_file_name_follows_the_platform(monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    assert ffmpeg_locator.ffmpeg_executable_name() == "ffmpeg.exe"
    monkeypatch.setattr(sys, "platform", "linux")
    assert ffmpeg_locator.ffmpeg_executable_name() == "ffmpeg"
    monkeypatch.setattr(sys, "platform", "darwin")
    assert ffmpeg_locator.ffmpeg_executable_name() == "ffmpeg"


def test_a_build_named_by_the_environment_is_used_first(monkeypatch, tmp_path):
    built = _make_executable(tmp_path / "bin" / ffmpeg_locator.ffmpeg_executable_name())
    monkeypatch.setenv("BASIL_FFMPEG_PREFIX", str(tmp_path))
    monkeypatch.setattr(ffmpeg_locator.shutil, "which", lambda name: "/usr/bin/" + name)

    assert ffmpeg_locator.find_bundled_ffmpeg() == built
    assert ffmpeg_locator.resolve_ffmpeg_command() == built


def test_a_prefix_without_a_binary_falls_through_to_path(monkeypatch, tmp_path):
    monkeypatch.setenv("BASIL_FFMPEG_PREFIX", str(tmp_path))
    monkeypatch.setattr(ffmpeg_locator, "find_bundled_ffmpeg", lambda: None)
    monkeypatch.setattr(ffmpeg_locator.shutil, "which", lambda name: "/opt/tools/" + name)

    assert ffmpeg_locator.resolve_ffmpeg_command() == "/opt/tools/" + ffmpeg_locator.ffmpeg_executable_name()


def test_nothing_anywhere_leaves_the_bare_name_so_the_spawn_reports_it_missing(monkeypatch):
    monkeypatch.setattr(ffmpeg_locator, "find_bundled_ffmpeg", lambda: None)
    monkeypatch.setattr(ffmpeg_locator.shutil, "which", lambda name: None)

    assert ffmpeg_locator.resolve_ffmpeg_command() == "ffmpeg"


def test_a_file_that_cannot_run_is_not_chosen(monkeypatch, tmp_path):
    name = ffmpeg_locator.ffmpeg_executable_name()
    target = tmp_path / "bin" / name
    target.parent.mkdir(parents=True)
    target.write_text("not executable")
    target.chmod(0o644)
    monkeypatch.setenv("BASIL_FFMPEG_PREFIX", str(tmp_path))
    monkeypatch.setattr(ffmpeg_locator.os, "getcwd", lambda: str(tmp_path / "nowhere"))

    if os.name == "nt":
        pytest.skip("Windows has no executable bit to withhold")
    assert ffmpeg_locator.find_bundled_ffmpeg() != str(target)
