"""
Custom Models Registry - User-defined models with persistent JSON storage.

This module provides storage and CRUD operations for user-defined custom models
that connect to OpenAI-compatible or Anthropic-compatible API endpoints, or that run a GGUF file (llama_cpp) or an MLX folder (mlx) on this Mac.

STORAGE:
    Custom models are stored in ~/.basil/config/custom_models.json

USAGE:
    from .custom_models_registry import (
        get_custom_models,
        add_custom_model,
        update_custom_model,
        remove_custom_model,
    )
"""

import json
import logging
from pathlib import Path
from typing import Any, Dict, Optional, Tuple
from filelock import FileLock

logger = logging.getLogger(__name__)

# Storage location.
CUSTOM_MODELS_DIR = Path.home() / ".basil" / "config"
CUSTOM_MODELS_FILE = CUSTOM_MODELS_DIR / "custom_models.json"
CUSTOM_MODELS_LOCK = CUSTOM_MODELS_DIR / "custom_models.json.lock"

# In-memory cache of custom models. It is reloaded whenever the file on disk changes, so an entry added by hand or by another process shows up without restarting the backend.
_custom_models_cache: Optional[Dict[str, Dict[str, Any]]] = None
# The (modification time in nanoseconds, size in bytes) of the file the cache was read from, or None when the file did not exist.
_custom_models_signature: Optional[Tuple[int, int]] = None

# Handlers a custom model may use. The first two call a remote API; the last two run a model file or folder on this Mac.
CUSTOM_MODEL_HANDLERS = ("openai_compatible", "anthropic_compatible", "llama_cpp", "mlx")
LOCAL_CUSTOM_MODEL_HANDLERS = ("llama_cpp", "mlx")


def _ensure_directory() -> None:
    """Ensure the config directory exists."""
    CUSTOM_MODELS_DIR.mkdir(parents=True, exist_ok=True)


def _file_signature() -> Optional[Tuple[int, int]]:
    """The modification time and size of the custom models file, or None when it does not exist."""
    try:
        stat = CUSTOM_MODELS_FILE.stat()
    except FileNotFoundError:
        return None
    return (stat.st_mtime_ns, stat.st_size)


def _load_custom_models() -> Dict[str, Dict[str, Any]]:
    """Load custom models from disk.
    
    Returns:
        Dict mapping model_id to model config.
    """
    global _custom_models_cache, _custom_models_signature

    # The signature is read before the file so a write that lands while the file is being read is seen as a change on the next call.
    signature = _file_signature()
    if _custom_models_cache is not None and signature == _custom_models_signature:
        return _custom_models_cache

    _ensure_directory()
    previous_cache = _custom_models_cache

    if signature is None:
        _custom_models_cache = {}
        _custom_models_signature = None
        return _custom_models_cache

    try:
        with FileLock(str(CUSTOM_MODELS_LOCK), timeout=5):
            with open(CUSTOM_MODELS_FILE, "r") as f:
                data = json.load(f)
                _custom_models_cache = data.get("models", {})
                _custom_models_signature = signature
                if previous_cache is None:
                    logger.info(f"Loaded {len(_custom_models_cache)} custom models from {CUSTOM_MODELS_FILE}")
                else:
                    logger.info(f"Reloaded {len(_custom_models_cache)} custom models after {CUSTOM_MODELS_FILE} changed on disk")
    except json.JSONDecodeError as e:
        logger.error(f"Failed to parse custom models JSON: {e}")
        # A file caught half-written by a hand edit must not wipe the models already loaded, so the last good list stays until the file changes again.
        _custom_models_cache = previous_cache if previous_cache is not None else {}
        _custom_models_signature = signature
    except Exception as e:
        logger.error(f"Failed to load custom models: {e}")
        _custom_models_cache = previous_cache if previous_cache is not None else {}
        _custom_models_signature = signature

    return _custom_models_cache


def _save_custom_models() -> None:
    """Save custom models to disk."""
    global _custom_models_cache, _custom_models_signature
    
    if _custom_models_cache is None:
        return
    
    _ensure_directory()
    
    try:
        with FileLock(str(CUSTOM_MODELS_LOCK), timeout=5):
            data = {"models": _custom_models_cache}
            # Write to temp file first, then rename for atomicity.
            tmp_path = CUSTOM_MODELS_FILE.with_suffix(".json.tmp")
            with open(tmp_path, "w") as f:
                json.dump(data, f, indent=2)
            tmp_path.replace(CUSTOM_MODELS_FILE)
            # Our own write must not look like an outside change on the next read.
            _custom_models_signature = _file_signature()
            logger.info(f"Saved {len(_custom_models_cache)} custom models to {CUSTOM_MODELS_FILE}")
    except Exception as e:
        logger.error(f"Failed to save custom models: {e}")
        raise


def _invalidate_cache() -> None:
    """Invalidate the in-memory cache to force reload from disk."""
    global _custom_models_cache, _custom_models_signature
    _custom_models_cache = None
    _custom_models_signature = None


def get_custom_models() -> Dict[str, Dict[str, Any]]:
    """Get all custom models.
    
    Returns:
        Dict mapping model_id to model config. Returns a copy to prevent mutation.
    """
    return dict(_load_custom_models())


def get_custom_model(model_id: str) -> Optional[Dict[str, Any]]:
    """Get a specific custom model by ID.
    
    Args:
        model_id: The unique model identifier.
        
    Returns:
        Model config dict, or None if not found.
    """
    models = _load_custom_models()
    cfg = models.get(model_id)
    return dict(cfg) if cfg else None


def add_custom_model(model_id: str, config: Dict[str, Any]) -> None:
    """Add a new custom model.
    
    Args:
        model_id: Unique identifier for the model.
        config: Model configuration matching CustomModelConfig schema.
        
    Raises:
        ValueError: If model_id already exists or config is invalid.
    """
    models = _load_custom_models()
    
    if model_id in models:
        raise ValueError(f"Custom model '{model_id}' already exists")
    
    # Validate handler type first (needed for field validation).
    valid_handlers = list(CUSTOM_MODEL_HANDLERS)
    handler = config.get("handler")
    if handler not in valid_handlers:
        raise ValueError(f"Handler must be one of: {valid_handlers}")
    
    # Validate required fields based on handler type.
    common_required = ["handler", "location", "provider", "display_name", 
                       "context_window", "max_output_tokens"]
    
    if handler not in LOCAL_CUSTOM_MODEL_HANDLERS:
        # API models require base_url and model_identifier
        required_fields = common_required + ["base_url", "model_identifier"]
    else:
        # Local models require either model_path or download_url
        required_fields = common_required
        if not config.get("model_path") and not config.get("download_url"):
            raise ValueError("Local models require either 'model_path' or 'download_url'")
    
    missing = [f for f in required_fields if f not in config]
    if missing:
        raise ValueError(f"Missing required fields: {missing}")
    _validate_server_type(config)
    
    # Add the model.
    models[model_id] = config
    _save_custom_models()
    logger.info(f"Added custom model: {model_id}")


def _validate_server_type(config: Dict[str, Any]) -> None:
    server_type = config.get("server_type")
    if server_type is None:
        return
    if server_type not in ("openai_compatible", "ollama"):
        raise ValueError("server_type must be 'openai_compatible' or 'ollama'")
    if server_type == "ollama" and config.get("handler") != "openai_compatible":
        raise ValueError("server_type 'ollama' requires the openai_compatible handler")


def update_custom_model(model_id: str, config: Dict[str, Any]) -> None:
    """Update an existing custom model.
    
    Args:
        model_id: The model ID to update.
        config: New model configuration (replaces existing).
        
    Raises:
        ValueError: If model_id does not exist.
    """
    models = _load_custom_models()
    
    if model_id not in models:
        raise ValueError(f"Custom model '{model_id}' does not exist")
    
    # Validate handler type.
    valid_handlers = list(CUSTOM_MODEL_HANDLERS)
    if config.get("handler") not in valid_handlers:
        raise ValueError(f"Handler must be one of: {valid_handlers}")
    _validate_server_type(config)
    
    # Update the model.
    models[model_id] = config
    _save_custom_models()
    logger.info(f"Updated custom model: {model_id}")


def remove_custom_model(model_id: str) -> None:
    """Remove a custom model.
    
    Args:
        model_id: The model ID to remove.
        
    Raises:
        ValueError: If model_id does not exist.
    """
    models = _load_custom_models()
    
    if model_id not in models:
        raise ValueError(f"Custom model '{model_id}' does not exist")
    
    del models[model_id]
    _save_custom_models()
    logger.info(f"Removed custom model: {model_id}")


def reload_custom_models() -> Dict[str, Dict[str, Any]]:
    """Force reload custom models from disk.
    
    The registry also reloads by itself when the file's modification time or size changes, so this is for an explicit "reload now" request.
    
    Returns:
        Dict mapping model_id to model config.
    """
    _invalidate_cache()
    return get_custom_models()
