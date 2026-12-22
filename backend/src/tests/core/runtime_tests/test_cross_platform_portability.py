"""Unit tests for Phase 3 cross-platform backend portability modules."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

from api.core.models.platform_capabilities import detect_platform_capabilities
from api.core.runtime.file_lock import exclusive_file_lock
from api.core.runtime.platform_paths import resolve_basil_home, resolve_data_dir, resolve_models_dir
from api.core.runtime.process_control import (
    detached_subprocess_kwargs,
    is_process_group_alive,
    kill_process_group,
    quit_surviving_subprocess_kwargs,
    terminate_process_group,
)
from api.services.agent_processing.tools.direct_application_interactions.shell.job_watchdog_runner import (
    build_watchdog_argv,
)
from api.services.voice_mode.kokoro_engine import KokoroEngine, KokoroOnnxEngine, create_kokoro_engine
from api.services.whisper_live_core.local_agreement.sentence_splitter import CrossPlatformSentenceSplitter


def test_sentence_splitter_preserves_abbreviations_and_decimals() -> None:
    splitter = CrossPlatformSentenceSplitter()
    assert splitter.split("") == []
    assert splitter.split("   ") == []
    assert splitter.split("Dr. Smith met at 3.14 p.m. today. Next sentence!") == [
        "Dr. Smith met at 3.14 p.m. today.",
        "Next sentence!",
    ]
    assert splitter.split("Hello world? Yes! Done.") == ["Hello world?", "Yes!", "Done."]


def test_process_control_lifecycle() -> None:
    detached = detached_subprocess_kwargs()
    surviving = quit_surviving_subprocess_kwargs()
    assert isinstance(detached, dict)
    assert isinstance(surviving, dict)

    proc = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(30)"],
        **detached,
    )
    try:
        assert is_process_group_alive(proc.pid) is True
        terminate_process_group(proc.pid)
        proc.wait(timeout=5)
    finally:
        if proc.poll() is None:
            kill_process_group(proc.pid)
            proc.wait(timeout=5)
    assert proc.poll() is not None


def test_exclusive_file_lock_creates_lockfile(tmp_path: Path) -> None:
    lock_path = tmp_path / "nested" / "store.lock"
    with exclusive_file_lock(lock_path):
        assert lock_path.exists()


def test_platform_paths_respect_basil_home_override(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("BASIL_HOME", str(tmp_path / "custom-basil"))
    assert resolve_basil_home() == (tmp_path / "custom-basil").resolve()
    assert resolve_data_dir() == (tmp_path / "custom-basil").resolve() / "data"
    assert resolve_models_dir() == (tmp_path / "custom-basil").resolve() / "models"


def test_job_watchdog_runner_enforces_limit(tmp_path: Path) -> None:
    exit_path = tmp_path / "timed.exit"
    argv = build_watchdog_argv(
        [sys.executable, "-c", "import time; time.sleep(30)"],
        exit_path=exit_path,
        limit_seconds=1,
        poll_seconds=0.2,
    )
    env = dict(os.environ)
    backend_src = str(Path(__file__).resolve().parents[3])
    env["PYTHONPATH"] = backend_src + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    subprocess.run(argv, timeout=15, env=env)
    assert (tmp_path / "timed.exit.limit").exists()
    assert exit_path.exists()


def test_platform_capabilities_shape() -> None:
    mac = detect_platform_capabilities(platform_override="darwin", arch_override="arm64").to_dict()
    assert mac["platform"] == "darwin"
    assert mac["arch"] == "arm64"
    assert mac["supports_applescript"] is True
    assert mac["preferred_tts_backends"] == ["kokoro_mlx", "kokoro_onnx"]

    win = detect_platform_capabilities(platform_override="win32", arch_override="AMD64").to_dict()
    assert win["platform"] == "win32"
    assert win["supports_applescript"] is False
    assert win["supports_mlx"] is False
    assert win["preferred_tts_backends"] == ["kokoro_onnx"]

    lin = detect_platform_capabilities(platform_override="linux", arch_override="x86_64").to_dict()
    assert lin["platform"] == "linux"
    assert lin["preferred_llm_backends"] == ["llama_cpp"]


def test_create_kokoro_engine_platform_selection(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    assert isinstance(create_kokoro_engine(tmp_path), KokoroOnnxEngine)

    monkeypatch.setattr(sys, "platform", "linux")
    assert isinstance(create_kokoro_engine(tmp_path), KokoroOnnxEngine)

    monkeypatch.setattr(sys, "platform", "darwin")
    import platform as _platform

    monkeypatch.setattr(_platform, "machine", lambda: "arm64")
    assert isinstance(create_kokoro_engine(tmp_path), KokoroEngine)


def test_system_capabilities_route_and_non_posix_runner(tmp_path: Path) -> None:
    import asyncio
    from fastapi.testclient import TestClient
    from api.main import app
    from api.services.agent_processing.tools.direct_application_interactions.shell.shell_process_runner import (
        _run_non_posix_shell_process,
    )

    client = TestClient(app)
    resp = client.get("/system/capabilities")
    assert resp.status_code == 200
    body = resp.json()
    assert body["platform"] in ("darwin", "win32", "linux")
    assert "preferred_tts_backends" in body

    outcome = asyncio.run(
        _run_non_posix_shell_process(
            sys.executable,
            ["-c", "print('hello-cross-platform')"],
            cwd=str(tmp_path),
            env=dict(os.environ),
            timeout_seconds=10.0,
        )
    )
    assert outcome.exit_code == 0
    assert b"hello-cross-platform" in outcome.stdout_bytes
    assert outcome.timed_out is False


def test_onnx_voice_pack_manifest_and_browser_cross_os_dispatch(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio
    from api.core.models.platform_capabilities import detect_platform_capabilities
    from api.services.voice_mode.pack_manifest import (
        ONNX_PACK_FILES,
        PACK_FILES,
        get_active_pack_files,
        get_active_pack_total_bytes,
    )
    from api.services.agent_processing.tools.direct_application_interactions.browser_automation import (
        browser_runtime,
        browser_session_runtime,
    )

    assert detect_platform_capabilities(platform_override="darwin", arch_override="arm64").supports_mac_contacts is True
    assert detect_platform_capabilities(platform_override="win32", arch_override="x64").supports_mac_contacts is False
    assert detect_platform_capabilities(platform_override="linux", arch_override="x64").supports_mac_contacts is False

    assert get_active_pack_files(platform_name="darwin", machine="arm64") == PACK_FILES
    win_pack = get_active_pack_files(platform_name="win32", machine="x86_64")
    assert win_pack == ONNX_PACK_FILES
    assert any(item.local_relative_path == "kokoro/kokoro-v1_0.onnx" for item in win_pack)
    assert any(item.local_relative_path == "kokoro/voices/af_heart.npy" for item in win_pack)
    assert get_active_pack_total_bytes(platform_name="linux", machine="x86_64") > 0

    assert browser_session_runtime.default_browser_session_mode("darwin") == browser_session_runtime.BrowserSessionMode.USER_BROWSER
    assert browser_session_runtime.default_browser_session_mode("win32") == browser_session_runtime.BrowserSessionMode.BASIL_AUTOMATION_BROWSER
    assert browser_session_runtime.default_browser_session_mode("linux") == browser_session_runtime.BrowserSessionMode.BASIL_AUTOMATION_BROWSER

    class _FakePage:
        async def evaluate(self, script: str) -> dict:
            assert "return 42" in script
            return {"ok": True, "value": 42}

    class _FakeRuntime:
        async def start(self) -> None:
            return None

        def _require_page(self) -> _FakePage:
            return _FakePage()

    monkeypatch.setattr(browser_runtime, "_get_or_create_cross_os_runtime", lambda: _FakeRuntime())
    ok, stdout, stderr = asyncio.run(
        browser_runtime.execute_browser_javascript("Chrome", "return 42;", platform_name="win32")
    )
    assert ok is True
    assert stderr == ""
    assert '"value": 42' in stdout
