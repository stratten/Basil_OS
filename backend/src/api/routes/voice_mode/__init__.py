"""Voice Mode routes: status, settings, voice pack, voiceprint, listening log, preview, and the session WebSocket."""

from fastapi import APIRouter

from .pack_routes import router as pack_router
from .session_route import router as session_router
from .status_routes import router as status_router

router = APIRouter(prefix="/voice-mode", tags=["Voice Mode"])
router.include_router(status_router)
router.include_router(pack_router)
router.include_router(session_router)

__all__ = ["router"]
