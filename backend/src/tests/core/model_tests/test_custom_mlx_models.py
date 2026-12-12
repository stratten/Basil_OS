"""Custom MLX models: schema, folder helpers, routes, loading, download, and the Settings reasoning list."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from api.core.models.base_model import ModelState
from api.core.models.model_types import ModelCapability
from api.core.models.models_registry import custom_models_registry as registry
from api.core.models.reasoning import mlx_model
from api.core.models.reasoning.mlx_model import MlxModel
from api.core.services import model_service as model_service_module
from api.core.services.custom_models import (
    CustomModelCreate,
    DownloadRequest,
    is_mlx_repository,
    read_mlx_folder_metadata,
    validate_mlx_folder,
)
from api.core.services.custom_models.download_service import CustomModelDownloadService
from api.core.services.model_service import ModelService

from .mlx_fakes import make_engine, response


def _mlx_folder(parent: Path, name: str = "heretic-mlx", config: dict | None = None) -> Path:
    folder = parent / name
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "config.json").write_text(json.dumps(config if config is not None else {"model_type": "qwen3", "architectures": ["Qwen3ForCausalLM"], "max_position_embeddings": 262144}))
    (folder / "model.safetensors").write_bytes(b"weights")
    return folder


@pytest.fixture
def isolated_registry(monkeypatch, tmp_path):
    config_dir = tmp_path / "config"
    monkeypatch.setattr(registry, "CUSTOM_MODELS_DIR", config_dir)
    monkeypatch.setattr(registry, "CUSTOM_MODELS_FILE", config_dir / "custom_models.json")
    monkeypatch.setattr(registry, "CUSTOM_MODELS_LOCK", config_dir / "custom_models.json.lock")
    registry._invalidate_cache()
    yield config_dir
    registry._invalidate_cache()


def _create_request(**overrides) -> CustomModelCreate:
    values = {
        "model_id": "heretic-mlx",
        "display_name": "Heretic MLX",
        "handler": "mlx",
        "context_window": 262144,
        "max_output_tokens": 4096,
    }
    values.update(overrides)
    return CustomModelCreate(**values)


# ---------------------------------------------------------------- schema and folder helpers


def test_create_accepts_mlx_with_a_path_or_a_download_url():
    assert _create_request(model_path="/models/heretic").handler == "mlx"
    assert _create_request(download_url="https://huggingface.co/mlx-community/Qwen3-8B-4bit").handler == "mlx"


def test_create_rejects_mlx_with_neither_path_nor_url():
    with pytest.raises(ValidationError, match="mlx handler requires"):
        _create_request()


def test_download_request_filename_is_optional():
    assert DownloadRequest().filename is None
    assert DownloadRequest(filename="model.gguf").filename == "model.gguf"


def test_is_mlx_repository_needs_config_weights_and_no_gguf():
    assert is_mlx_repository(["config.json", "model.safetensors", "tokenizer.json"])
    assert not is_mlx_repository(["model.safetensors"])
    assert not is_mlx_repository(["config.json"])
    assert not is_mlx_repository(["config.json", "model.safetensors", "model-q4.gguf"])
    assert not is_mlx_repository([])


def test_validate_mlx_folder_reports_each_problem(tmp_path):
    assert validate_mlx_folder(tmp_path / "missing") is not None
    empty = tmp_path / "empty"
    empty.mkdir()
    assert "config.json" in validate_mlx_folder(empty)
    (empty / "config.json").write_text("{}")
    assert ".safetensors" in validate_mlx_folder(empty)
    assert validate_mlx_folder(_mlx_folder(tmp_path)) is None


def test_read_mlx_folder_metadata_reads_context_architecture_and_name(tmp_path):
    folder = _mlx_folder(tmp_path)

    assert read_mlx_folder_metadata(folder) == {"model_name": "heretic-mlx", "context_window": 262144, "architecture": "Qwen3ForCausalLM"}


def test_read_mlx_folder_metadata_finds_a_nested_text_config(tmp_path):
    folder = _mlx_folder(tmp_path, config={"model_type": "qwen3_5", "text_config": {"max_position_embeddings": 131072}})

    metadata = read_mlx_folder_metadata(folder)

    assert metadata["context_window"] == 131072
    assert metadata["architecture"] == "qwen3_5"


def test_read_mlx_folder_metadata_survives_a_broken_config(tmp_path):
    folder = _mlx_folder(tmp_path)
    (folder / "config.json").write_text("{not json")

    assert read_mlx_folder_metadata(folder) == {}


# ---------------------------------------------------------------- routes


@pytest.fixture
def routes(isolated_registry, monkeypatch, tmp_path):
    from api.routes.model_routes import custom_routes

    models_dir = tmp_path / "models"
    models_dir.mkdir()
    monkeypatch.setattr(custom_routes, "get_models_dir", lambda: models_dir)
    return SimpleNamespace(module=custom_routes, models_dir=models_dir, tmp_path=tmp_path)


@pytest.mark.asyncio
async def test_create_route_stores_an_mlx_model_as_local(routes):
    folder = _mlx_folder(routes.tmp_path)

    response_body = await routes.module.create_custom_model(_create_request(model_path=str(folder)))

    assert response_body.config["handler"] == "mlx"
    assert response_body.config["location"] == "local"
    assert registry.get_custom_model("heretic-mlx")["model_path"] == str(folder)


@pytest.mark.asyncio
async def test_create_route_rejects_a_path_that_is_not_an_mlx_folder(routes):
    plain = routes.tmp_path / "not-mlx"
    plain.mkdir()

    with pytest.raises(HTTPException) as raised:
        await routes.module.create_custom_model(_create_request(model_path=str(plain)))

    assert raised.value.status_code == 400
    assert "config.json" in raised.value.detail
    assert registry.get_custom_models() == {}


@pytest.mark.asyncio
async def test_create_route_keeps_a_download_url_mlx_model_without_a_path(routes):
    url = "https://huggingface.co/mlx-community/Qwen3-8B-4bit"

    response_body = await routes.module.create_custom_model(_create_request(download_url=url))

    assert response_body.config["download_url"] == url
    assert "model_path" not in response_body.config


@pytest.mark.asyncio
async def test_reload_route_returns_a_hand_added_entry(routes, isolated_registry):
    folder = _mlx_folder(routes.tmp_path)
    isolated_registry.mkdir(parents=True, exist_ok=True)
    (isolated_registry / "custom_models.json").write_text(json.dumps({"models": {}}))
    assert (await routes.module.list_custom_models()).count == 0

    entry = {"handler": "mlx", "location": "local", "provider": "custom", "display_name": "Hand", "context_window": 1000, "max_output_tokens": 100, "model_path": str(folder)}
    (isolated_registry / "custom_models.json").write_text(json.dumps({"models": {"hand": entry}}))

    reloaded = await routes.module.reload_custom_models_endpoint()

    assert reloaded.count == 1
    assert "hand" in reloaded.models


@pytest.mark.asyncio
async def test_local_metadata_route_reads_an_mlx_folder(routes):
    folder = _mlx_folder(routes.tmp_path)

    result = await routes.module.get_local_gguf_metadata(file_path=str(folder))

    assert result["success"] is True
    assert result["context_window"] == 262144
    assert result["architecture"] == "Qwen3ForCausalLM"


@pytest.mark.asyncio
async def test_local_metadata_route_rejects_a_folder_without_weights(routes):
    folder = routes.tmp_path / "half"
    folder.mkdir()
    (folder / "config.json").write_text("{}")

    result = await routes.module.get_local_gguf_metadata(file_path=str(folder))

    assert result["success"] is False
    assert ".safetensors" in result["error"]


@pytest.mark.asyncio
async def test_local_metadata_route_calls_the_real_gguf_reader_for_a_gguf_file(routes, monkeypatch):
    gguf = routes.tmp_path / "phi3.gguf"
    gguf.write_bytes(b"GGUF")
    monkeypatch.setattr(routes.module, "extract_gguf_metadata", lambda path: {"context_window": 4096, "architecture": "phi3", "model_name": "Phi 3"})

    result = await routes.module.get_local_gguf_metadata(file_path=str(gguf))

    assert result == {"success": True, "filename": "phi3.gguf", "context_window": 4096, "architecture": "phi3", "model_name": "Phi 3", "error": None}


@pytest.mark.asyncio
async def test_delete_with_files_removes_a_folder_inside_the_models_directory(routes):
    folder = _mlx_folder(routes.models_dir)
    await routes.module.create_custom_model(_create_request(model_path=str(folder)))

    result = await routes.module.delete_custom_model("heretic-mlx", delete_files=True, clear_hf_cache=False)

    assert "files removed" in result["message"]
    assert not folder.exists()
    assert registry.get_custom_models() == {}


@pytest.mark.asyncio
async def test_delete_with_files_leaves_a_folder_outside_the_models_directory(routes):
    folder = _mlx_folder(routes.tmp_path, name="my-own-folder")
    await routes.module.create_custom_model(_create_request(model_path=str(folder)))

    result = await routes.module.delete_custom_model("heretic-mlx", delete_files=True, clear_hf_cache=False)

    assert "left in place" in result["message"]
    assert folder.exists()
    assert registry.get_custom_models() == {}


# ---------------------------------------------------------------- loading


@pytest.fixture
def mlx_engines(monkeypatch):
    monkeypatch.setattr(mlx_model, "_MLX_ENGINE_CACHE", {})
    monkeypatch.setattr(mlx_model, "_MLX_WRAPPERS_BY_KEY", {})
    monkeypatch.setattr(mlx_model, "mlx_runtime_available", lambda: True)
    monkeypatch.setenv("BASIL_MEMORY_PREFLIGHT", "0")
    built = []

    def build(model_path, context_window):
        harness = make_engine([response("Hi", 1, finish_reason="stop")], context_window=context_window, model_dir=model_path, load=False)
        built.append((model_path, context_window))
        return harness.engine

    monkeypatch.setattr(mlx_model, "_build_engine", build)
    return built


def _service(tmp_path) -> ModelService:
    service = ModelService.__new__(ModelService)
    service._active_models = {}
    service.models_dir = tmp_path
    return service


@pytest.mark.asyncio
async def test_load_custom_model_loads_an_mlx_folder_with_its_registry_context(isolated_registry, mlx_engines, tmp_path):
    folder = _mlx_folder(tmp_path)
    registry.add_custom_model("heretic-mlx", {
        "handler": "mlx", "location": "local", "provider": "custom", "display_name": "Heretic MLX",
        "context_window": 32768, "max_output_tokens": 4096, "model_path": str(folder),
    })
    service = _service(tmp_path)

    model = await service.load_custom_model("heretic-mlx", {ModelCapability.REASONING})

    assert isinstance(model, MlxModel)
    assert model.state == ModelState.READY
    assert model.model_name == "heretic-mlx"
    assert mlx_engines == [(folder, 32768)]
    assert service._active_models["heretic-mlx"] is model


@pytest.mark.asyncio
async def test_load_custom_model_reports_a_missing_mlx_folder(isolated_registry, mlx_engines, tmp_path):
    registry.add_custom_model("gone", {
        "handler": "mlx", "location": "local", "provider": "custom", "display_name": "Gone",
        "context_window": 4096, "max_output_tokens": 512, "model_path": str(tmp_path / "missing"),
    })

    with pytest.raises(RuntimeError, match="MLX model folder not found"):
        await _service(tmp_path).load_custom_model("gone", {ModelCapability.REASONING})


@pytest.mark.asyncio
async def test_load_custom_model_reports_an_mlx_model_that_was_never_downloaded(isolated_registry, mlx_engines, tmp_path):
    registry.add_custom_model("pending", {
        "handler": "mlx", "location": "local", "provider": "custom", "display_name": "Pending",
        "context_window": 4096, "max_output_tokens": 512, "download_url": "https://huggingface.co/mlx-community/Qwen3-8B-4bit",
    })

    with pytest.raises(RuntimeError, match="no model_path"):
        await _service(tmp_path).load_custom_model("pending", {ModelCapability.REASONING})


@pytest.mark.asyncio
async def test_load_custom_model_no_longer_fails_for_a_local_gguf_model(isolated_registry, monkeypatch, tmp_path):
    gguf = tmp_path / "phi3.gguf"
    gguf.write_bytes(b"GGUF")
    registry.add_custom_model("phi3", {
        "handler": "llama_cpp", "location": "local", "provider": "custom", "display_name": "Phi 3",
        "context_window": 4096, "max_output_tokens": 512, "model_path": str(gguf),
    })

    class FakeLlamaCpp:
        def __init__(self, model_path, required_capabilities):
            self.model_path = model_path
            self.state = ModelState.UNLOADED
            self.applied = None

        def apply_registry_config(self, config):
            self.applied = config

        async def load(self):
            self.state = ModelState.READY

    monkeypatch.setattr(model_service_module, "LlamaCppModel", FakeLlamaCpp)

    model = await _service(tmp_path).load_custom_model("phi3", {ModelCapability.REASONING})

    assert model.state == ModelState.READY
    assert model.model_name == "phi3"
    assert model.applied["context_window"] == 4096


# ---------------------------------------------------------------- download


@pytest.fixture
def mlx_download(isolated_registry, monkeypatch, tmp_path):
    models_dir = tmp_path / "models"
    models_dir.mkdir()
    progress = []
    # The package re-exports the service instance under the module's name, so the module itself comes from sys.modules.
    service_module = sys.modules["api.core.services.custom_models.download_service"]
    monkeypatch.setattr(service_module, "get_models_dir", lambda: models_dir)
    monkeypatch.setattr(service_module, "write_progress", lambda model_id, fraction, status, message="": progress.append((status, message)))
    monkeypatch.setattr(service_module, "cleanup_progress", lambda model_id: progress.append(("cleanup", "")))
    monkeypatch.setattr(service_module, "expected_snapshot_bytes", lambda repo_id, allow, ignore: 100)
    monkeypatch.setattr(service_module, "MLX_PROGRESS_POLL_SECONDS", 0.01)
    registry.add_custom_model("qwen-mlx", {
        "handler": "mlx", "location": "local", "provider": "custom", "display_name": "Qwen MLX",
        "context_window": 40960, "max_output_tokens": 4096,
        "download_url": "https://huggingface.co/mlx-community/Qwen3-8B-4bit",
    })
    return SimpleNamespace(models_dir=models_dir, progress=progress, module=service_module)


def _patch_snapshot(monkeypatch, files: dict[str, bytes] | None, calls: list):
    import huggingface_hub

    def fake_snapshot_download(**kwargs):
        calls.append(kwargs)
        if files is None:
            raise RuntimeError("repository not found")
        target = Path(kwargs["local_dir"])
        for name, content in files.items():
            (target / name).write_bytes(content)
        return str(target)

    monkeypatch.setattr(huggingface_hub, "snapshot_download", fake_snapshot_download)


@pytest.mark.asyncio
async def test_mlx_download_fetches_the_repo_into_the_models_folder_and_points_the_model_at_it(mlx_download, monkeypatch):
    calls: list = []
    _patch_snapshot(monkeypatch, {"config.json": b"{}", "model.safetensors": b"weights"}, calls)

    result = await CustomModelDownloadService().download_model("qwen-mlx", DownloadRequest())

    expected = mlx_download.models_dir / "qwen-mlx"
    assert result.success is True
    assert result.model_path == str(expected)
    assert registry.get_custom_model("qwen-mlx")["model_path"] == str(expected)
    assert calls[0]["repo_id"] == "mlx-community/Qwen3-8B-4bit"
    assert calls[0]["local_dir"] == str(expected)
    assert "*.safetensors" in calls[0]["allow_patterns"] and "*.gguf" in calls[0]["ignore_patterns"]
    assert ("completed", "Download complete") in mlx_download.progress
    assert mlx_download.progress[-1] == ("cleanup", "")
    assert not mlx_download.module._active_downloads


@pytest.mark.asyncio
async def test_mlx_download_reports_a_repository_that_is_not_an_mlx_model(mlx_download, monkeypatch):
    _patch_snapshot(monkeypatch, {"README.json": b"{}"}, [])

    result = await CustomModelDownloadService().download_model("qwen-mlx", DownloadRequest())

    assert result.success is False
    assert "config.json" in result.error
    assert "model_path" not in registry.get_custom_model("qwen-mlx")
    assert any(status == "error" for status, _ in mlx_download.progress)
    assert not mlx_download.module._active_downloads


@pytest.mark.asyncio
async def test_mlx_download_failure_is_reported_and_can_be_retried(mlx_download, monkeypatch):
    _patch_snapshot(monkeypatch, None, [])
    first = await CustomModelDownloadService().download_model("qwen-mlx", DownloadRequest())
    assert first.success is False
    assert "repository not found" in first.error

    _patch_snapshot(monkeypatch, {"config.json": b"{}", "model.safetensors": b"weights"}, [])
    second = await CustomModelDownloadService().download_model("qwen-mlx", DownloadRequest())

    assert second.success is True


@pytest.mark.asyncio
async def test_gguf_download_still_requires_a_filename(mlx_download):
    registry.add_custom_model("phi3-remote", {
        "handler": "llama_cpp", "location": "local", "provider": "custom", "display_name": "Phi 3",
        "context_window": 4096, "max_output_tokens": 512,
        "download_url": "https://huggingface.co/microsoft/Phi-3-mini-4k-instruct-gguf",
    })

    result = await CustomModelDownloadService().download_model("phi3-remote", DownloadRequest(filename=""))

    assert result.success is False
    assert result.error == "No filename"


# ---------------------------------------------------------------- Settings reasoning list


def test_reasoning_list_labels_local_custom_models_and_marks_them_as_not_api(isolated_registry):
    from api.routes.settings_routes.api_models.reasoning_routes import _custom_reasoning_models

    common = {"location": "local", "provider": "custom", "context_window": 4096, "max_output_tokens": 512, "capabilities": ["reasoning"]}
    registry.add_custom_model("mlx-one", {**common, "handler": "mlx", "display_name": "MLX One", "model_path": "/tmp/mlx-one"})
    registry.add_custom_model("gguf-one", {**common, "handler": "llama_cpp", "display_name": "GGUF One", "model_path": "/tmp/one.gguf"})
    registry.add_custom_model("api-one", {**common, "location": "cloud", "handler": "anthropic_compatible", "display_name": "API One", "base_url": "http://x", "model_identifier": "x"})

    by_id = {model["id"]: model for model in _custom_reasoning_models()}

    assert by_id["mlx-one"]["is_api_model"] is False
    assert by_id["mlx-one"]["description"] == "Custom Local MLX reasoning model"
    assert by_id["gguf-one"]["is_api_model"] is False
    assert by_id["gguf-one"]["description"] == "Custom Local GGUF reasoning model"
    assert by_id["api-one"]["is_api_model"] is True
    assert by_id["api-one"]["description"] == "Custom Anthropic-Compatible reasoning model"
    assert set(model["id"] for model in _custom_reasoning_models(local_only=True)) == {"mlx-one", "gguf-one"}
