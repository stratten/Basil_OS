"""Routes for the icon a person chooses for a connection."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from api.core.security.backend_request_guard import require_host_credential
from api.services.mcp_connectors.connection_icon_service import (
    ConnectionIconError,
    ConnectionIconNotFoundError,
    clear_connection_icon,
    set_connection_icon,
)

from .connection_route_helpers import connection_to_dto
from .models import ConnectionDTO, SetConnectionIconRequest


def register_icon_routes(router: APIRouter) -> None:
    """Attach the icon endpoints to the connections router. Both need the host credential: setting one makes the backend fetch an address. Both are POST, like the local-server actions, so the native client keeps the plain-language reason a refused icon comes back with, and so each returns the updated connection."""
    router.add_api_route(
        "/{connection_id}/icon",
        put_connection_icon,
        methods=["POST"],
        response_model=ConnectionDTO,
        dependencies=[Depends(require_host_credential)],
        name="put_connection_icon",
    )
    router.add_api_route(
        "/{connection_id}/icon/clear",
        delete_connection_icon,
        methods=["POST"],
        response_model=ConnectionDTO,
        dependencies=[Depends(require_host_credential)],
        name="delete_connection_icon",
    )


async def put_connection_icon(connection_id: str, payload: SetConnectionIconRequest) -> ConnectionDTO:
    """Fetch the image at the given address, check it, and keep it as this connection's icon."""
    try:
        record = await set_connection_icon(connection_id, payload.source)
    except ConnectionIconNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ConnectionIconError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return connection_to_dto(record)


async def delete_connection_icon(connection_id: str) -> ConnectionDTO:
    """Remove the icon the person chose. The connection falls back to its server's icon, then to the plug glyph."""
    try:
        record = clear_connection_icon(connection_id)
    except ConnectionIconNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return connection_to_dto(record)


__all__ = ["delete_connection_icon", "put_connection_icon", "register_icon_routes"]
