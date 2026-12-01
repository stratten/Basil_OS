"""The Voice Mode session WebSocket."""

from __future__ import annotations

import logging

from fastapi import APIRouter, WebSocket

logger = logging.getLogger(__name__)

router = APIRouter()

CLOSE_BAD_REQUEST = 4400
CLOSE_ALREADY_ACTIVE = 4409
CLOSE_INTERNAL = 4500


@router.websocket("/ws")
async def voice_session_socket(websocket: WebSocket) -> None:
    from api.dependencies import get_knowledge_service, get_model_usage_service
    from api.services.voice_mode.ephemeral_tasks import sweep_ephemeral_tasks
    from api.services.voice_mode.services import attach_panel_source, claim_session, get_voice_services, release_session, release_voice_services
    from api.services.voice_mode.session import VoiceSession
    from api.services.voice_mode.settings_store import get_settings_store, get_state_store
    from api.services.voice_mode.shadow_log import get_shadow_log

    await websocket.accept()
    mode = websocket.query_params.get("mode", "session")
    if websocket.query_params.get("client") != "native" or mode not in ("session", "enrollment"):
        await websocket.close(code=CLOSE_BAD_REQUEST)
        return
    if not claim_session(websocket):
        await websocket.close(code=CLOSE_ALREADY_ACTIVE)
        return
    try:
        knowledge_service = get_knowledge_service()
        if mode == "session":
            try:
                await sweep_ephemeral_tasks(get_state_store(), knowledge_service)
            except Exception:
                logger.warning("Voice Mode could not sweep finished ad-hoc tasks", exc_info=True)
        try:
            session = VoiceSession(
                websocket,
                mode=mode,
                services=get_voice_services(),
                settings_store=get_settings_store(),
                state_store=get_state_store(),
                shadow_log=get_shadow_log(),
                knowledge_service=knowledge_service,
                model_usage_service=get_model_usage_service(),
                wake_word_service=getattr(websocket.app.state, "wake_word_service", None),
            )
        except Exception:
            logger.exception("Voice Mode could not create a session")
            await release_voice_services()
            await websocket.close(code=CLOSE_INTERNAL)
            return
        if mode == "session":
            attach_panel_source(websocket, session)
        await session.run()
    finally:
        release_session(websocket)
