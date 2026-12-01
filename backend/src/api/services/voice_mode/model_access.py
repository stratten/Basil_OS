"""Resolves reasoning models for Voice Mode, with a strict local-only path for ambient listening."""

from __future__ import annotations

import logging
from typing import Any, Optional

from api.core.models.model_types import ModelCapability

logger = logging.getLogger(__name__)


def is_local_model(model: Any) -> bool:
    from api.core.models.reasoning.model_runtime_profile import resolve_runtime_model_profile

    try:
        return resolve_runtime_model_profile(model).location == "local"
    except Exception:
        logger.debug("Could not read runtime profile for locality check", exc_info=True)
        return False


def installed_local_reasoning_variants(model_usage_service: Any) -> list[tuple[str, str]]:
    """Return (model_type, variant) for every installed local model that declares the reasoning capability."""
    found: list[tuple[str, str]] = []
    installed = model_usage_service.model_service.get_installed_models()
    for model_type, model_info in installed.items():
        for variant, variant_info in model_info.get("variants", {}).items():
            capabilities = variant_info.get("capabilities", [])
            if isinstance(capabilities, list) and "reasoning" in capabilities:
                found.append((model_type, variant))
    return found


def local_reasoning_installed(model_usage_service: Any) -> bool:
    try:
        return bool(installed_local_reasoning_variants(model_usage_service))
    except Exception:
        logger.debug("Could not list installed models", exc_info=True)
        return False


async def resolve_configured_model(model_usage_service: Any) -> Optional[Any]:
    """The user's configured reasoning model (local or cloud), used only after speech is known to be addressed to Basil."""
    from api.core.models.preferences import Preferences

    configured = (Preferences.load().models.reasoning_model or "").strip() or None
    try:
        return await model_usage_service.get_model_for_task({ModelCapability.REASONING}, explicit_model_id=configured)
    except Exception:
        logger.warning("Voice Mode could not load the configured reasoning model", exc_info=True)
        return None


async def resolve_selected_model(model_usage_service: Any, model_id: str) -> Optional[Any]:
    """Exactly the model the person chose for a role, or None when it cannot be loaded.

    This deliberately does not use get_model_for_task, which swaps in the configured or fallback model when the requested one fails. A role pinned to a model on this Mac must never quietly move to a provider, and a provider choice must not quietly become some other provider, so a failure is reported as None and the caller falls back to the role's Automatic behavior.
    """
    from api.core.models.models_registry import get_custom_models

    model_id = (model_id or "").strip()
    if not model_id:
        return None
    capabilities = {ModelCapability.REASONING}
    try:
        if model_id in get_custom_models():
            return await model_usage_service.model_service.load_custom_model(model_id, capabilities)
        return await model_usage_service.model_service.load_model_by_id(model_id, capabilities)
    except Exception:
        logger.warning("Voice Mode could not load the chosen model %s; the role will use Automatic instead", model_id, exc_info=True)
        return None


async def resolve_local_model(model_usage_service: Any) -> Optional[Any]:
    """A local reasoning model, or None. Used for ambient classification so unaddressed speech never reaches a cloud model."""
    configured = await resolve_configured_model(model_usage_service)
    if configured is not None and is_local_model(configured):
        return configured
    try:
        designated = await model_usage_service.get_designated_local_fallback_model({ModelCapability.REASONING})
    except Exception:
        designated = None
    if designated is not None and is_local_model(designated):
        return designated
    try:
        for model_type, variant in installed_local_reasoning_variants(model_usage_service):
            try:
                loaded = await model_usage_service.model_service.load_model(model_type, variant, {ModelCapability.REASONING})
            except Exception:
                logger.warning("Local model %s/%s failed to load for Voice Mode", model_type, variant, exc_info=True)
                continue
            if loaded is not None and is_local_model(loaded):
                return loaded
    except Exception:
        logger.debug("Could not enumerate local models", exc_info=True)
    return None
