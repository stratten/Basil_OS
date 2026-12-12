"""The local reasoning models Basil holds in memory right now, and a way to release one.

Settings shows this list so a person can free memory without restarting Basil. The llama.cpp and MLX caches are the source of truth, and both modules are imported only inside the functions because they import this package's loaders.
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, List, Optional

logger = logging.getLogger(__name__)

_BYTES_PER_GB = 1024.0 ** 3


@dataclass(frozen=True)
class LoadedModel:
    cache_key: str
    name: str
    engine: str
    size_gb: float
    context_tokens: Optional[int]


def _path_size_bytes(path: Path) -> int:
    try:
        if path.is_dir():
            return sum(entry.stat().st_size for entry in path.rglob("*") if entry.is_file())
        return int(os.path.getsize(path))
    except OSError:
        return 0


def _context_tokens(native: Any) -> Optional[int]:
    reader = getattr(native, "n_ctx", None)
    try:
        value = reader() if callable(reader) else reader
        return int(value) if value else None
    except Exception:
        return None


def list_loaded_models() -> List[LoadedModel]:
    """Every local model with a live native context, largest first."""
    from .reasoning import llama_cpp_model, mlx_model

    with llama_cpp_model._MODEL_EXECUTION_LOCKS_GUARD:
        llama_entries = list(llama_cpp_model._MODEL_CACHE.items())
    with mlx_model._MLX_CACHE_GUARD:
        mlx_entries = list(mlx_model._MLX_ENGINE_CACHE.items())

    loaded: List[LoadedModel] = []
    for engine_name, entries in (("llama_cpp", llama_entries), ("mlx", mlx_entries)):
        for cache_key, native in entries:
            path = Path(cache_key)
            loaded.append(
                LoadedModel(
                    cache_key=cache_key,
                    name=path.stem if engine_name == "llama_cpp" else path.name,
                    engine=engine_name,
                    size_gb=round(_path_size_bytes(path) / _BYTES_PER_GB, 1),
                    context_tokens=_context_tokens(native),
                )
            )
    loaded.sort(key=lambda model: model.size_gb, reverse=True)
    return loaded


def resident_model_gb() -> float:
    """Memory Basil holds for loaded local models, for the memory-preflight refusal message."""
    try:
        return sum(model.size_gb for model in list_loaded_models())
    except Exception:
        logger.debug("Loaded model sizes could not be read", exc_info=True)
        return 0.0


def unload_loaded_model(cache_key: str) -> bool:
    """Close one loaded model by its cache key. Waits for a generation still running on it. Returns False when no such model is loaded."""
    from .reasoning import llama_cpp_model, mlx_model

    if llama_cpp_model._evict_native_context(cache_key):
        return True
    return mlx_model._evict_mlx_engine(cache_key)
