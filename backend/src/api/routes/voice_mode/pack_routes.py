"""Install and remove the optional Voice Mode download."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Response

from api.services.voice_mode.pack_installer import get_pack_installer
from api.services.voice_mode.settings_store import get_settings_store

from .models import PackStatusModel

router = APIRouter(prefix="/pack")


@router.post("/install", response_model=PackStatusModel, summary="Download the Voice Mode pack")
async def install_pack(response: Response) -> PackStatusModel:
    installer = get_pack_installer()
    before = installer.status()
    started = installer.start()
    response.status_code = 202 if before.state != "installing" and started.state == "installing" else 200
    return PackStatusModel(**started.as_dict())


@router.delete("", response_model=PackStatusModel, summary="Remove the Voice Mode pack")
def delete_pack() -> PackStatusModel:
    from api.services.voice_mode.services import session_is_active

    if session_is_active():
        raise HTTPException(status_code=409, detail={"code": "session_active", "message": "Stop Voice Mode before removing its download."})
    installer = get_pack_installer()
    try:
        installer.uninstall()
    except RuntimeError:
        raise HTTPException(status_code=409, detail={"code": "install_in_progress", "message": "The download is still in progress."})
    get_settings_store().update({"enabled": False})
    return PackStatusModel(**installer.status().as_dict())
