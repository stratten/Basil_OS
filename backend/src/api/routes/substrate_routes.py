"""Work from Anywhere (shared substrate) settings routes. Every route needs the host credential, so only the desktop app's own settings bridge
can reach them: the pairing code, the trusted-device list and the setting that grants control are never available to an agent or a webview."""

from __future__ import annotations

from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from api.core.models.preference_models.substrate import SUBSTRATE_APPROVAL_POLICIES, SUBSTRATE_TRANSPORTS
from api.core.preferences.preferences_io import load_preferences, update_preferences
from api.core.security.backend_request_guard import require_host_credential
from api.services.substrate.runtime import SubstrateRuntime

router = APIRouter(prefix="/api/v1/substrate", tags=["substrate"], dependencies=[Depends(require_host_credential)])


class SettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: Optional[bool] = None
    transport: Optional[str] = None
    local_folder_path: Optional[str] = Field(default=None, max_length=2000)
    default_approval_policy: Optional[str] = None
    trust_folder_access: Optional[bool] = None
    encrypt_documents: Optional[bool] = None
    dropbox_app_key: Optional[str] = Field(default=None, max_length=200)
    google_client_id: Optional[str] = Field(default=None, max_length=200)
    google_client_secret: Optional[str] = Field(default=None, max_length=400)


class PairingStart(BaseModel):
    model_config = ConfigDict(extra="forbid")

    trust_level: str = "confirm"


class RequestRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: str


def _runtime(request: Request) -> SubstrateRuntime:
    runtime = getattr(request.app.state, "substrate_runtime", None)
    if runtime is None:
        raise HTTPException(status_code=503, detail="Work from Anywhere is not available in this build")
    return runtime


def _settings_view() -> Dict[str, Any]:
    settings = load_preferences().substrate
    return {
        "enabled": settings.enabled,
        "transport": settings.transport,
        "local_folder_path": settings.local_folder_path,
        "default_approval_policy": settings.default_approval_policy,
        "trust_folder_access": settings.trust_folder_access,
        "encrypt_documents": settings.encrypt_documents,
        "dropbox_app_key": settings.oauth_client_id_overrides.get("dropbox", ""),
        "google_client_id": settings.oauth_client_id_overrides.get("google_drive", ""),
        "transports": list(SUBSTRATE_TRANSPORTS),
        "approval_policies": list(SUBSTRATE_APPROVAL_POLICIES),
    }


def _peer_view(peer) -> Dict[str, Any]:
    return {
        "peer_id": peer.peer_id, "display_name": peer.display_name, "platform": peer.platform, "paired_at": peer.paired_at,
        "revoked_at": peer.revoked_at, "last_seen_at": peer.last_seen_at, "approval_policy": peer.approval_policy,
    }


@router.get("/status")
async def status(request: Request) -> Dict[str, Any]:
    runtime = _runtime(request)
    body: Dict[str, Any] = {
        "settings": _settings_view(), "state": runtime.state, "detail": runtime.detail, "dropbox": runtime.dropbox_status(),
        "google_drive": runtime.google_status(),
        "service": None, "peers": [], "audit": [],
    }
    if runtime.service is not None:
        body["service"] = runtime.service.status()
        body["peers"] = [_peer_view(peer) for peer in runtime.service.peers()]
        body["audit"] = runtime.store.list_audit(30)
    return body


@router.put("/settings")
async def update_settings(update: SettingsUpdate, request: Request) -> Dict[str, Any]:
    runtime = _runtime(request)
    changes = update.model_dump(exclude_unset=True)
    if "transport" in changes and changes["transport"] not in SUBSTRATE_TRANSPORTS:
        raise HTTPException(status_code=422, detail="Unknown storage location")
    if "default_approval_policy" in changes and changes["default_approval_policy"] not in SUBSTRATE_APPROVAL_POLICIES:
        raise HTTPException(status_code=422, detail="Unknown approval policy")

    def mutate(preferences) -> None:
        settings = preferences.substrate
        overrides = dict(settings.oauth_client_id_overrides)
        for field, provider in (("dropbox_app_key", "dropbox"), ("google_client_id", "google_drive")):
            value = changes.pop(field, None)
            if value is not None:
                overrides[provider] = value.strip()
        for field, value in changes.items():
            setattr(settings, field, value)
        settings.oauth_client_id_overrides = overrides

    secret = changes.pop("google_client_secret", None)
    if secret is not None:
        await runtime.set_google_client_secret(secret)
    update_preferences(mutate)
    await runtime.configure()
    return await status(request)


def _service(request: Request):
    service = _runtime(request).service
    if service is None:
        raise HTTPException(status_code=409, detail="Work from Anywhere is turned off or still starting")
    return service


@router.post("/pairing/start")
async def start_pairing(body: PairingStart, request: Request) -> Dict[str, Any]:
    if body.trust_level not in ("confirm", "folder_access"):
        raise HTTPException(status_code=422, detail="Unknown trust level")
    return await _service(request).start_pairing(body.trust_level)


@router.post("/pairing/stop")
async def stop_pairing(request: Request) -> Dict[str, Any]:
    await _service(request).stop_pairing()
    return _service(request).status()


@router.post("/pairing/confirm")
async def confirm_pairing(body: RequestRef, request: Request) -> Dict[str, Any]:
    if not await _service(request).executor.confirm_pairing(body.request_id):
        raise HTTPException(status_code=404, detail="That request is no longer waiting")
    return _service(request).status()


@router.post("/pairing/deny")
async def deny_pairing(body: RequestRef, request: Request) -> Dict[str, Any]:
    if not await _service(request).executor.deny_pairing(body.request_id):
        raise HTTPException(status_code=404, detail="That request is no longer waiting")
    return _service(request).status()


@router.post("/peers/{peer_id}/revoke")
async def revoke_peer(peer_id: str, request: Request) -> Dict[str, Any]:
    if not await _service(request).revoke_peer(peer_id):
        raise HTTPException(status_code=404, detail="No active device with that id")
    return {"revoked": peer_id}


@router.post("/dropbox/connect")
async def connect_dropbox(request: Request) -> Dict[str, str]:
    try:
        return {"authorize_url": await _runtime(request).begin_dropbox_sign_in()}
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.post("/dropbox/disconnect")
async def disconnect_dropbox(request: Request) -> Dict[str, Any]:
    await _runtime(request).sign_out_dropbox()
    return await status(request)


@router.post("/google-drive/connect")
async def connect_google_drive(request: Request) -> Dict[str, str]:
    try:
        return {"authorize_url": await _runtime(request).begin_google_sign_in()}
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.post("/google-drive/disconnect")
async def disconnect_google_drive(request: Request) -> Dict[str, Any]:
    await _runtime(request).sign_out_google()
    return await status(request)
