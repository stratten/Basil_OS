"""Exposes cross-platform local AI and OS capability introspection at GET /system/capabilities."""

from __future__ import annotations

from typing import Any, Dict

from fastapi import APIRouter

from api.core.models.platform_capabilities import detect_platform_capabilities

router = APIRouter(tags=["system"])


@router.get("/system/capabilities")
async def get_system_capabilities() -> Dict[str, Any]:
    """Return platform-specific local model, ASR, TTS, and OS automation capabilities."""
    return detect_platform_capabilities().to_dict()
