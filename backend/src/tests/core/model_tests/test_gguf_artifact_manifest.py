from __future__ import annotations

import hashlib
from pathlib import Path

import pytest

from api.core.models.model_download.artifacts import ModelArtifactStore


def _manifest() -> dict:
    payloads = [b"one", b"two", b"three", b"four"]
    return {
        "artifact_root": "qwen-next",
        "primary_artifact": "model-00001-of-00004.gguf",
        "artifact_files": [
            {
                "file": f"model-{index:05d}-of-00004.gguf",
                "download_url": (
                    "https://huggingface.co/example/repo/resolve/main/"
                    f"model-{index:05d}-of-00004.gguf"
                ),
                "sha256": hashlib.sha256(payload).hexdigest(),
                "size_bytes": len(payload),
            }
            for index, payload in enumerate(payloads, start=1)
        ],
    }


def test_manifest_requires_every_declared_shard(tmp_path: Path) -> None:
    store = ModelArtifactStore(tmp_path, tmp_path / "legacy")
    config = _manifest()
    root = tmp_path / config["artifact_root"]
    root.mkdir()
    (root / config["primary_artifact"]).write_bytes(b"one")

    assert store.artifact_manifest_is_complete(config, tmp_path) is False

    for item, payload in zip(config["artifact_files"], [b"one", b"two", b"three", b"four"]):
        (root / item["file"]).write_bytes(payload)

    assert store.artifact_manifest_is_complete(config, tmp_path) is True
    assert store._manifest_primary_path(config, tmp_path) == root / config["primary_artifact"]


@pytest.mark.asyncio
async def test_manifest_download_promotes_only_verified_complete_root(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from api.core.models.model_download.direct_file_downloader import DirectFileDownloader

    config = _manifest()
    source_files = {}
    for item, payload in zip(config["artifact_files"], [b"one", b"two", b"three", b"four"]):
        source = tmp_path / f"source-{item['file']}"
        source.write_bytes(payload)
        source_files[item["file"]] = source

    def fake_hub_download(*, filename: str, **_kwargs: object) -> str:
        return str(source_files[Path(filename).name])

    monkeypatch.setattr("huggingface_hub.hf_hub_download", fake_hub_download)
    store = ModelArtifactStore(tmp_path / "models", tmp_path / "legacy")
    store.models_dir.mkdir()
    downloader = DirectFileDownloader(
        store.models_dir,
        store,
        object(),
        object(),
    )

    progress = []

    async def update_progress(*args: object, **kwargs: object) -> None:
        progress.append((args, kwargs))

    monkeypatch.setattr(downloader, "update_progress", update_progress)
    primary = await downloader.download_artifact_manifest("Qwen", "next", config)

    assert primary.is_file()
    assert store.artifact_manifest_is_complete(config, store.models_dir) is True
    assert any(kwargs.get("status") == "completed" for _, kwargs in progress)


def _store_with_registry(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, registry: dict) -> ModelArtifactStore:
    monkeypatch.setattr("api.core.models.model_download.artifacts.get_downloadable_models", lambda: registry)
    store = ModelArtifactStore(tmp_path / "models", tmp_path / "legacy")
    store.models_dir.mkdir()
    return store


def test_a_file_with_the_variant_name_is_not_the_model_when_the_registry_names_another_file(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    registry = {"Qwen-qwen3-30b-a3b-q4km": {"handler": "llama_cpp", "capabilities": ["reasoning"], "display_name": "Instruct 2507", "on_disk_name": "qwen3-30b-a3b-instruct-2507-q4km"}}
    store = _store_with_registry(monkeypatch, tmp_path, registry)
    (store.models_dir / "qwen3-30b-a3b-q4km.gguf").write_bytes(b"earlier hybrid download")

    assert store.get_installed_models() == {}


def test_the_file_the_registry_names_is_installed_with_or_without_an_extension(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    registry = {
        "Qwen-qwen3-30b-a3b-q4km": {"handler": "llama_cpp", "capabilities": ["reasoning"], "display_name": "Instruct 2507", "on_disk_name": "qwen3-30b-a3b-instruct-2507-q4km"},
        "NVIDIA-parakeet-folder": {"handler": "onnx", "capabilities": ["transcription"], "display_name": "Parakeet", "on_disk_name": "parakeet-onnx"},
    }
    store = _store_with_registry(monkeypatch, tmp_path, registry)
    (store.models_dir / "qwen3-30b-a3b-instruct-2507-q4km.gguf").write_bytes(b"model")
    (store.models_dir / "parakeet-onnx").mkdir()

    installed = store.get_installed_models()

    assert installed["Qwen"]["variants"]["qwen3-30b-a3b-q4km"]["path"] == str(store.models_dir / "qwen3-30b-a3b-instruct-2507-q4km.gguf")
    assert installed["Qwen"]["variants"]["qwen3-30b-a3b-q4km"]["valid"] is True
    assert installed["NVIDIA"]["variants"]["parakeet-folder"]["path"] == str(store.models_dir / "parakeet-onnx")


def test_an_entry_without_an_on_disk_name_is_still_found_by_its_variant(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    registry = {"Qwen-plain-model": {"handler": "llama_cpp", "capabilities": ["reasoning"], "display_name": "Plain"}}
    store = _store_with_registry(monkeypatch, tmp_path, registry)
    (store.models_dir / "plain-model.gguf").write_bytes(b"model")

    assert store.get_installed_models()["Qwen"]["variants"]["plain-model"]["model_id"] == "Qwen-plain-model"
