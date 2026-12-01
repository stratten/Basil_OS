import asyncio
import hashlib
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from api.services.voice_mode import ephemeral_tasks, pack_installer, pack_manifest, paths
from api.services.voice_mode.pack_manifest import ALLOWED_VOICES, DEFAULT_VOICE, PACK_FILES, PACK_TOTAL_BYTES, PackFile
from api.services.voice_mode.settings_store import VoiceSettingsStore, VoiceStateStore
from api.services.voice_mode.shadow_log import ShadowLog


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _tiny_pack(monkeypatch):
    """Replace the pinned pack with two small files so the installer logic can run for real."""
    payloads = {"kokoro/a.bin": b"alpha-bytes", "speaker/b.bin": b"bravo-bytes-longer"}
    files = tuple(
        PackFile("repo/x", "rev", name.split("/")[-1], name, len(data), _sha(data)) for name, data in payloads.items()
    )
    monkeypatch.setattr(pack_installer, "PACK_FILES", files)
    monkeypatch.setattr(pack_installer, "PACK_TOTAL_BYTES", sum(len(item) for item in payloads.values()))
    return payloads, files


def _good_downloader(payloads, calls=None):
    def download(item, staging, on_bytes):
        if calls is not None:
            calls.append(item.local_relative_path)
        target = staging / item.remote_path
        target.write_bytes(payloads[item.local_relative_path])
        on_bytes(len(payloads[item.local_relative_path]))
        return target

    return download


def test_pinned_pack_matches_the_documented_total():
    assert PACK_TOTAL_BYTES == 357_826_372
    assert len(PACK_FILES) == 11
    assert DEFAULT_VOICE in ALLOWED_VOICES
    assert len(ALLOWED_VOICES) == 8
    assert all(len(item.sha256) == 64 for item in PACK_FILES)
    assert pack_manifest.KOKORO_REVISION == "a71e4d38b236d968966a2002c4c895dbd12b1c3c"


def test_pack_is_not_installed_without_a_manifest(voice_roots):
    assert pack_installer.pack_is_installed() is False
    assert pack_installer.VoicePackInstaller().status().state == "not_installed"


@pytest.mark.asyncio
async def test_install_downloads_verifies_and_writes_manifest_last(voice_roots, monkeypatch):
    payloads, files = _tiny_pack(monkeypatch)
    calls: list[str] = []
    installer = pack_installer.VoicePackInstaller(downloader=_good_downloader(payloads, calls))
    started = installer.start()
    assert started.state == "installing"
    await installer._task
    assert installer.status().state == "installed"
    assert installer.status().progress == 1.0
    assert pack_installer.pack_is_installed() is True
    manifest = json.loads(paths.pack_manifest_path().read_text(encoding="utf-8"))
    assert set(manifest["files"]) == {item.local_relative_path for item in files}
    assert calls == ["kokoro/a.bin", "speaker/b.bin"]
    assert not (paths.voice_pack_dir() / ".staging").exists()


@pytest.mark.asyncio
async def test_a_second_start_while_installing_does_not_begin_another(voice_roots, monkeypatch):
    payloads, _ = _tiny_pack(monkeypatch)
    calls: list[str] = []
    installer = pack_installer.VoicePackInstaller(downloader=_good_downloader(payloads, calls))
    installer.start()
    again = installer.start()
    assert again.state == "installing"
    await installer._task
    assert calls.count("kokoro/a.bin") == 1


@pytest.mark.asyncio
async def test_a_hash_mismatch_fails_the_install_and_leaves_no_manifest(voice_roots, monkeypatch):
    payloads, _ = _tiny_pack(monkeypatch)
    tampered = dict(payloads)
    tampered["kokoro/a.bin"] = b"ALPHA-BYTES"
    installer = pack_installer.VoicePackInstaller(downloader=_good_downloader(tampered))
    installer.start()
    await installer._task
    status = installer.status()
    assert status.state == "failed"
    assert "SHA-256" in status.error
    assert not paths.pack_manifest_path().exists()
    assert not (paths.voice_pack_dir() / "kokoro" / "a.bin").exists()
    assert pack_installer.pack_is_installed() is False


@pytest.mark.asyncio
async def test_a_wrong_size_fails_the_install(voice_roots, monkeypatch):
    payloads, _ = _tiny_pack(monkeypatch)
    short = dict(payloads)
    short["speaker/b.bin"] = b"short"
    installer = pack_installer.VoicePackInstaller(downloader=_good_downloader(short))
    installer.start()
    await installer._task
    assert installer.status().state == "failed"
    assert "wrong size" in installer.status().error


@pytest.mark.asyncio
async def test_a_downloader_exception_is_reported_as_failed(voice_roots, monkeypatch):
    _tiny_pack(monkeypatch)

    def broken(item, staging, on_bytes):
        raise OSError("network down")

    installer = pack_installer.VoicePackInstaller(downloader=broken)
    installer.start()
    await installer._task
    assert installer.status().state == "failed"
    assert installer.status().error == "network down"


@pytest.mark.asyncio
async def test_a_retry_after_failure_resumes_and_skips_verified_files(voice_roots, monkeypatch):
    payloads, _ = _tiny_pack(monkeypatch)
    failing = dict(payloads)
    failing["speaker/b.bin"] = b"corrupt-bytes-xx!"
    first = pack_installer.VoicePackInstaller(downloader=_good_downloader(failing))
    first.start()
    await first._task
    assert first.status().state == "failed"
    calls: list[str] = []
    second = pack_installer.VoicePackInstaller(downloader=_good_downloader(payloads, calls))
    second.start()
    await second._task
    assert second.status().state == "installed"
    assert calls == ["speaker/b.bin"]


@pytest.mark.asyncio
async def test_start_when_complete_does_not_download(voice_roots, monkeypatch):
    payloads, _ = _tiny_pack(monkeypatch)
    installer = pack_installer.VoicePackInstaller(downloader=_good_downloader(payloads))
    installer.start()
    await installer._task
    calls: list[str] = []
    other = pack_installer.VoicePackInstaller(downloader=_good_downloader(payloads, calls))
    assert other.start().state == "installed"
    assert calls == []


@pytest.mark.asyncio
async def test_uninstall_removes_the_pack_and_refuses_during_an_install(voice_roots, monkeypatch):
    payloads, _ = _tiny_pack(monkeypatch)
    installer = pack_installer.VoicePackInstaller(downloader=_good_downloader(payloads))
    installer.start()
    with pytest.raises(RuntimeError):
        installer.uninstall()
    await installer._task
    installer.uninstall()
    assert not paths.voice_pack_dir().exists()
    assert installer.status().state == "not_installed"


def test_pack_with_a_missing_or_resized_file_is_not_installed(voice_roots, monkeypatch):
    payloads, files = _tiny_pack(monkeypatch)
    root = paths.voice_pack_dir(create=True)
    for item in files:
        target = root / item.local_relative_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(payloads[item.local_relative_path])
    paths.pack_manifest_path().write_text(
        json.dumps({"version": 1, "files": {item.local_relative_path: item.sha256 for item in files}}), encoding="utf-8"
    )
    assert pack_installer.pack_is_installed() is True
    (root / files[0].local_relative_path).write_bytes(b"x")
    assert pack_installer.pack_is_installed() is False
    (root / files[0].local_relative_path).unlink()
    assert pack_installer.pack_is_installed() is False


def test_settings_defaults_update_and_validation(voice_roots):
    store = VoiceSettingsStore()
    defaults = store.load()
    assert defaults.enabled is False and defaults.entry_mode == "wake_word" and defaults.voice == "af_heart"
    updated = store.update({"enabled": True, "speech_rate": 1.1, "voice": "bm_george"})
    assert updated.enabled is True and store.load().voice == "bm_george"
    before = paths.settings_path().read_text(encoding="utf-8")
    for bad in (
        {"voice": "not_a_voice"},
        {"speech_rate": 2.0},
        {"entry_mode": "shouting"},
        {"engagement_window_seconds": 2},
        {"speaker_reject_threshold": 0.9},
        {"version": 2},
        {"unknown_field": 1},
    ):
        with pytest.raises(ValueError):
            store.update(bad)
    assert paths.settings_path().read_text(encoding="utf-8") == before


def test_a_corrupt_settings_file_falls_back_to_defaults_and_is_kept(voice_roots):
    paths.voice_data_dir(create=True)
    paths.settings_path().write_text("{not json", encoding="utf-8")
    store = VoiceSettingsStore()
    assert store.load().enabled is False
    assert paths.settings_path().with_name("settings.json.corrupt").exists()
    assert not paths.settings_path().exists()


def test_settings_write_leaves_no_temporary_file(voice_roots):
    VoiceSettingsStore().update({"enabled": True})
    assert [item.name for item in paths.voice_data_dir().iterdir()] == ["settings.json"]


def _seed_ephemeral(stamps):
    """Write the task ids an earlier version recorded. Nothing records them now, so a test plants them in the stored file."""
    path = paths.state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"version": 1}
    payload["ephemeral_task_ids"] = {task_id: stamp.isoformat() for task_id, stamp in stamps.items()}
    path.write_text(json.dumps(payload), encoding="utf-8")


def test_state_store_forgets_recorded_ephemeral_tasks_and_drops_the_old_conversation_keys(voice_roots):
    store = VoiceStateStore()
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    _seed_ephemeral({"task-a": now, "task-b": now})
    assert set(store.load().ephemeral_task_ids) == {"task-a", "task-b"}
    store.forget_ephemeral(["task-a", "missing"])
    assert set(store.load().ephemeral_task_ids) == {"task-b"}
    path = paths.state_path()
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload.update({"voice_conversation_id": "conv-1", "voice_conversation_last_used": now.isoformat()})
    path.write_text(json.dumps(payload), encoding="utf-8")
    loaded = store.load()
    assert set(loaded.ephemeral_task_ids) == {"task-b"} and not hasattr(loaded, "voice_conversation_id")
    store.forget_ephemeral([])
    assert "voice_conversation_id" not in path.read_text(encoding="utf-8")


def test_shadow_log_orders_newest_first_clamps_limit_counts_and_clears(voice_roots):
    log = ShadowLog()
    assert log.read() == [] and log.count() == 0
    for index in range(5):
        log.append({"text": f"utterance {index}"})
    assert [item["text"] for item in log.read(limit=2)] == ["utterance 4", "utterance 3"]
    assert len(log.read(limit=0)) == 1
    assert len(log.read(limit=10_000)) == 5
    assert log.count() == 5
    log.clear()
    log.clear()
    assert log.count() == 0


def test_shadow_log_prunes_old_and_malformed_lines(voice_roots):
    log = ShadowLog()
    paths.voice_data_dir(create=True)
    old = (datetime.now(timezone.utc) - timedelta(days=8)).isoformat()
    fresh = datetime.now(timezone.utc).isoformat()
    paths.shadow_log_path().write_text(
        json.dumps({"ts": old, "text": "old"}) + "\n" + "garbage\n" + json.dumps({"ts": fresh, "text": "fresh"}) + "\n",
        encoding="utf-8",
    )
    log.prune()
    assert [item["text"] for item in log.read()] == ["fresh"]


def test_shadow_log_prunes_automatically_every_n_appends(voice_roots, monkeypatch):
    from api.services.voice_mode import shadow_log

    monkeypatch.setattr(shadow_log, "PRUNE_EVERY_APPENDS", 3)
    log = ShadowLog()
    paths.voice_data_dir(create=True)
    old = (datetime.now(timezone.utc) - timedelta(days=9)).isoformat()
    paths.shadow_log_path().write_text(json.dumps({"ts": old, "text": "old"}) + "\n", encoding="utf-8")
    for index in range(3):
        log.append({"text": f"new {index}"})
    assert [item["text"] for item in reversed(log.read())] == ["new 0", "new 1", "new 2"]


class _FakeKnowledge:
    def __init__(self, tasks, outcomes):
        self._tasks = tasks
        self._outcomes = outcomes
        self.archived: list[str] = []
        self.agent_task_service = SimpleNamespace(archive_agent_task_chain=self._archive)

    async def get_agent_task(self, task_id):
        return self._tasks.get(task_id)

    async def _archive(self, task_id):
        self.archived.append(task_id)
        return self._outcomes.get(task_id, "ok")


@pytest.mark.asyncio
async def test_sweep_archives_only_old_terminal_chains(voice_roots):
    store = VoiceStateStore()
    now = datetime(2026, 5, 1, tzinfo=timezone.utc)
    old = now - timedelta(hours=30)
    recent = now - timedelta(hours=2)
    _seed_ephemeral({"done": old, "running": old, "fresh": recent, "gone": old, "busy": old})
    state_path = paths.state_path()
    payload = json.loads(state_path.read_text(encoding="utf-8"))
    payload["ephemeral_task_ids"]["bad-stamp"] = "not a time"
    state_path.write_text(json.dumps(payload), encoding="utf-8")
    knowledge = _FakeKnowledge(
        tasks={
            "done": SimpleNamespace(status="completed"),
            "running": SimpleNamespace(status="running"),
            "fresh": SimpleNamespace(status="completed"),
            "busy": SimpleNamespace(status="failed"),
        },
        outcomes={"busy": "active"},
    )
    archived = await ephemeral_tasks.sweep_ephemeral_tasks(store, knowledge, now=now)
    assert archived == 1
    assert knowledge.archived == ["done", "busy"]
    remaining = set(store.load().ephemeral_task_ids)
    assert remaining == {"running", "fresh", "busy"}


@pytest.mark.asyncio
async def test_sweep_without_state_is_a_no_op(voice_roots):
    store = VoiceStateStore()
    knowledge = _FakeKnowledge({}, {})
    assert await ephemeral_tasks.sweep_ephemeral_tasks(store, knowledge) == 0
    assert not paths.state_path().exists()
