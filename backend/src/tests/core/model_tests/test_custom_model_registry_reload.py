"""The custom model registry reloads when its file changes on disk, and accepts the mlx handler."""

from __future__ import annotations

import json
import os

import pytest

from api.core.models.models_registry import custom_models_registry as registry


@pytest.fixture
def isolated_registry(monkeypatch, tmp_path):
    monkeypatch.setattr(registry, "CUSTOM_MODELS_DIR", tmp_path)
    monkeypatch.setattr(registry, "CUSTOM_MODELS_FILE", tmp_path / "custom_models.json")
    monkeypatch.setattr(registry, "CUSTOM_MODELS_LOCK", tmp_path / "custom_models.json.lock")
    registry._invalidate_cache()
    yield tmp_path
    registry._invalidate_cache()


def _mlx_config(**overrides):
    config = {
        "handler": "mlx",
        "location": "local",
        "provider": "custom",
        "display_name": "Heretic MLX",
        "context_window": 262144,
        "max_output_tokens": 4096,
        "model_path": "/tmp/heretic-mlx",
    }
    config.update(overrides)
    return config


def _write_file(directory, models, bump_seconds=0):
    """Write the registry file by hand, the way a person editing it would, optionally moving its modification time forward so a same-size rewrite still differs."""
    path = directory / "custom_models.json"
    path.write_text(json.dumps({"models": models}, indent=2))
    if bump_seconds:
        stat = path.stat()
        os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + bump_seconds * 1_000_000_000))


def test_an_entry_added_by_hand_after_the_first_read_appears_without_a_restart(isolated_registry):
    _write_file(isolated_registry, {"phi3": _mlx_config(handler="llama_cpp", model_path="/tmp/phi3.gguf")})
    assert set(registry.get_custom_models()) == {"phi3"}

    _write_file(
        isolated_registry,
        {
            "phi3": _mlx_config(handler="llama_cpp", model_path="/tmp/phi3.gguf"),
            "heretic": _mlx_config(),
        },
        bump_seconds=5,
    )

    assert set(registry.get_custom_models()) == {"phi3", "heretic"}


def test_an_edit_that_keeps_the_same_size_is_still_noticed(isolated_registry):
    _write_file(isolated_registry, {"heretic": _mlx_config(display_name="Model A")})
    assert registry.get_custom_model("heretic")["display_name"] == "Model A"

    _write_file(isolated_registry, {"heretic": _mlx_config(display_name="Model B")}, bump_seconds=5)

    assert registry.get_custom_model("heretic")["display_name"] == "Model B"


def test_a_file_created_after_an_empty_first_read_is_picked_up(isolated_registry):
    assert registry.get_custom_models() == {}

    _write_file(isolated_registry, {"heretic": _mlx_config()})

    assert set(registry.get_custom_models()) == {"heretic"}


def test_a_half_written_edit_keeps_the_last_good_list_until_the_file_is_fixed(isolated_registry):
    _write_file(isolated_registry, {"heretic": _mlx_config()})
    assert set(registry.get_custom_models()) == {"heretic"}

    broken = isolated_registry / "custom_models.json"
    broken.write_text('{"models": {"heretic": ')
    os.utime(broken, ns=(broken.stat().st_atime_ns, broken.stat().st_mtime_ns + 5_000_000_000))
    assert set(registry.get_custom_models()) == {"heretic"}

    _write_file(isolated_registry, {"heretic": _mlx_config(), "second": _mlx_config(display_name="Second")}, bump_seconds=10)
    assert set(registry.get_custom_models()) == {"heretic", "second"}


def test_the_registrys_own_writes_do_not_look_like_outside_changes(isolated_registry):
    registry.add_custom_model("heretic", _mlx_config())

    assert registry._custom_models_signature == registry._file_signature()
    cached = registry._custom_models_cache
    registry.get_custom_models()
    assert registry._custom_models_cache is cached


def test_reload_custom_models_rereads_the_file_even_when_the_automatic_check_missed_a_change(isolated_registry):
    _write_file(isolated_registry, {"heretic": _mlx_config()})
    assert set(registry.get_custom_models()) == {"heretic"}

    # Simulate a change the stat check cannot see by recording the new file's signature as already loaded.
    _write_file(isolated_registry, {"other": _mlx_config()})
    registry._custom_models_signature = registry._file_signature()
    assert set(registry.get_custom_models()) == {"heretic"}

    assert set(registry.reload_custom_models()) == {"other"}


def test_add_accepts_an_mlx_model_with_a_folder_path(isolated_registry):
    registry.add_custom_model("heretic", _mlx_config())
    registry._invalidate_cache()

    assert registry.get_custom_model("heretic")["handler"] == "mlx"


def test_add_accepts_an_mlx_model_with_only_a_download_url(isolated_registry):
    config = _mlx_config(download_url="https://huggingface.co/mlx-community/Qwen3-8B-4bit")
    del config["model_path"]

    registry.add_custom_model("downloadable", config)

    assert registry.get_custom_model("downloadable")["download_url"].endswith("Qwen3-8B-4bit")


def test_add_rejects_an_mlx_model_with_no_path_and_no_url(isolated_registry):
    config = _mlx_config()
    del config["model_path"]

    with pytest.raises(ValueError, match="model_path"):
        registry.add_custom_model("nothing", config)

    assert registry.get_custom_models() == {}


def test_update_accepts_the_mlx_handler(isolated_registry):
    registry.add_custom_model("heretic", _mlx_config())

    registry.update_custom_model("heretic", _mlx_config(display_name="Renamed"))

    assert registry.get_custom_model("heretic")["display_name"] == "Renamed"


def test_unknown_handlers_are_still_rejected(isolated_registry):
    with pytest.raises(ValueError, match="Handler must be one of"):
        registry.add_custom_model("bad", _mlx_config(handler="onnx"))
