"""A connection's own icon: checked before it is kept, never cleared by a tool refresh, offered by the agent only after the user approves the exact address."""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytest
from fastapi import HTTPException

from api.core.models.preferences import MCPConnectionRecord, Preferences
from api.core.preferences import preferences_io
from api.routes.connections import icon_routes
from api.routes.connections.connection_route_helpers import connection_to_dto
from api.routes.connections.models import SetConnectionIconRequest
from api.services.agent_processing.tools.external_services import external_catalog_tool
from api.services.agent_processing.tools.external_services.external_catalog import set_connection_icon as action_module
from api.services.agent_processing.tools.external_services.external_connection_capability import apply_server_metadata_to_record
from api.services.mcp_connectors import connection_icon_service as service
from api.services.mcp_connectors.connection_icon_service import ConnectionIconError, ConnectionIconNotFoundError

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 24
PNG_DATA_URL = f"data:image/png;base64,{base64.b64encode(PNG).decode('ascii')}"
ADDRESS = "https://assets.example.org/logo.png"


class _RecordingApprovalService:
    instances: List["_RecordingApprovalService"] = []
    approve = True

    def __init__(self, websocket_manager=None):
        self.requests: List[tuple] = []
        _RecordingApprovalService.instances.append(self)

    async def request_approval(self, command, context=None):
        self.requests.append((command, dict(context or {})))
        return (_RecordingApprovalService.approve, False, "exact")


@pytest.fixture
def approvals(monkeypatch):
    _RecordingApprovalService.instances = []
    _RecordingApprovalService.approve = True
    monkeypatch.setattr(
        "api.services.agent_processing.tools.safety.execution_approval_service.ExecutionApprovalService",
        _RecordingApprovalService,
    )
    return _RecordingApprovalService


@pytest.fixture
def stored(monkeypatch) -> Dict[str, Preferences]:
    holder = {"value": Preferences()}
    holder["value"].connections.mcp_connections.append(MCPConnectionRecord(id="conn-bridge", friendly_name="Bridge", server_url="basil-stdio://conn-bridge"))
    monkeypatch.setattr(preferences_io, "load_preferences", lambda: holder["value"].model_copy(deep=True))
    monkeypatch.setattr(preferences_io, "save_preferences", lambda prefs: holder.__setitem__("value", prefs.model_copy(deep=True)))
    return holder


class _Fetches(list):
    """The recorded fetches, with `state["result"]` holding what the next fetch returns."""

    def __init__(self) -> None:
        super().__init__()
        self.state: Dict[str, Any] = {"result": PNG_DATA_URL}


@pytest.fixture
def fetches(monkeypatch) -> _Fetches:
    """Replaces the network fetch. Each call is recorded."""
    calls = _Fetches()

    async def fake_resolve(src: str, *, client=None, refresh: bool = False) -> Optional[str]:
        calls.append({"src": src, "refresh": refresh})
        return calls.state["result"]

    monkeypatch.setattr(service, "resolve_icon_source", fake_resolve)
    return calls


def _record(holder: Dict[str, Preferences]) -> MCPConnectionRecord:
    return holder["value"].connections.mcp_connections[0]


def _requests(approvals) -> List[tuple]:
    return [request for instance in approvals.instances for request in instance.requests]


# --- what counts as an icon address -------------------------------------------------------------


@pytest.mark.parametrize("source", [ADDRESS, f"  {ADDRESS}  ", PNG_DATA_URL, "HTTPS://assets.example.org/logo.png"])
def test_an_https_address_or_an_inline_image_is_accepted(source):
    assert service.check_icon_source(source) == source.strip()


@pytest.mark.parametrize(
    "source",
    ["", "   ", None, 7, "http://assets.example.org/logo.png", "file:///Users/me/logo.png", "javascript:alert(1)", "ftp://assets.example.org/logo.png", "assets.example.org/logo.png", "data:text/html;base64,QUJD"],
)
def test_anything_else_is_refused_with_a_plain_message(source):
    with pytest.raises(ConnectionIconError) as refused:
        service.check_icon_source(source)
    assert str(refused.value)


def test_an_address_or_inline_image_over_the_length_limit_is_refused():
    with pytest.raises(ConnectionIconError):
        service.check_icon_source("https://assets.example.org/" + "a" * service.MAX_ADDRESS_LENGTH)
    with pytest.raises(ConnectionIconError):
        service.check_icon_source("data:image/png;base64," + "A" * service.MAX_INLINE_IMAGE_LENGTH)


@pytest.mark.asyncio
async def test_an_inline_image_passes_the_real_checks_and_text_pretending_to_be_one_does_not():
    assert await service.fetch_icon_data_url(PNG_DATA_URL) == PNG_DATA_URL
    not_an_image = "data:image/png;base64," + base64.b64encode(b"<html>not an image</html>").decode("ascii")
    with pytest.raises(ConnectionIconError):
        await service.fetch_icon_data_url(not_an_image)


# --- setting and clearing -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_setting_an_icon_fetches_afresh_and_keeps_the_checked_result(stored, fetches):
    record = await service.set_connection_icon("conn-bridge", ADDRESS)

    assert record.custom_icon_data_url == PNG_DATA_URL
    assert _record(stored).custom_icon_data_url == PNG_DATA_URL
    assert fetches == [{"src": ADDRESS, "refresh": True}]


@pytest.mark.asyncio
async def test_an_icon_that_fails_the_checks_changes_nothing_and_says_why(stored, fetches):
    _record(stored).custom_icon_data_url = PNG_DATA_URL
    fetches.state["result"] = None

    with pytest.raises(ConnectionIconError) as refused:
        await service.set_connection_icon("conn-bridge", ADDRESS)

    assert "redirect" in str(refused.value)
    assert _record(stored).custom_icon_data_url == PNG_DATA_URL


@pytest.mark.asyncio
async def test_an_unknown_connection_is_reported_before_anything_is_fetched(stored, fetches):
    with pytest.raises(ConnectionIconNotFoundError):
        await service.set_connection_icon("conn-gone", ADDRESS)
    assert fetches == []


def test_clearing_removes_only_the_chosen_icon(stored):
    record = _record(stored)
    record.custom_icon_data_url = PNG_DATA_URL
    record.server_icon_data_url = "data:image/gif;base64,R0lGODlhAQABAAAAACw="

    cleared = service.clear_connection_icon("conn-bridge")

    assert cleared.custom_icon_data_url is None
    assert cleared.server_icon_data_url == "data:image/gif;base64,R0lGODlhAQABAAAAACw="
    with pytest.raises(ConnectionIconNotFoundError):
        service.clear_connection_icon("conn-gone")


# --- a tool refresh never takes a chosen icon away ----------------------------------------------


def test_a_refresh_that_advertises_no_icon_clears_the_advertised_one_but_keeps_the_chosen_one():
    record = MCPConnectionRecord(friendly_name="Bridge", server_url="basil-stdio://x", server_icon_data_url="data:image/gif;base64,R0lGODlhAQABAAAAACw=", custom_icon_data_url=PNG_DATA_URL)

    changed = apply_server_metadata_to_record(record, {"icons_advertised": False})

    assert changed is True
    assert record.server_icon_data_url is None
    assert record.custom_icon_data_url == PNG_DATA_URL


# --- what the connections list sends ------------------------------------------------------------


def test_the_list_draws_the_chosen_icon_over_the_advertised_one_and_exposes_it_separately():
    advertised = "data:image/gif;base64,R0lGODlhAQABAAAAACw="
    record = MCPConnectionRecord(friendly_name="Bridge", server_url="https://mcp.example.com/mcp", server_icon_data_url=advertised)
    assert connection_to_dto(record).server_icon_data_url == advertised
    assert connection_to_dto(record).custom_icon_data_url is None

    record.custom_icon_data_url = PNG_DATA_URL
    dto = connection_to_dto(record)
    assert dto.server_icon_data_url == PNG_DATA_URL
    assert dto.custom_icon_data_url == PNG_DATA_URL


# --- the Settings routes ------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_set_route_returns_the_connection_with_its_new_icon(stored, fetches):
    dto = await icon_routes.put_connection_icon("conn-bridge", SetConnectionIconRequest(source=ADDRESS))
    assert dto.custom_icon_data_url == PNG_DATA_URL and dto.server_icon_data_url == PNG_DATA_URL


@pytest.mark.asyncio
async def test_the_set_route_answers_404_for_an_unknown_connection_and_400_for_a_refused_icon(stored, fetches):
    with pytest.raises(HTTPException) as missing:
        await icon_routes.put_connection_icon("conn-gone", SetConnectionIconRequest(source=ADDRESS))
    assert missing.value.status_code == 404

    with pytest.raises(HTTPException) as refused:
        await icon_routes.put_connection_icon("conn-bridge", SetConnectionIconRequest(source="http://assets.example.org/logo.png"))
    assert refused.value.status_code == 400 and "https" in refused.value.detail


@pytest.mark.asyncio
async def test_the_clear_route_removes_the_icon_and_answers_404_for_an_unknown_connection(stored):
    _record(stored).custom_icon_data_url = PNG_DATA_URL
    dto = await icon_routes.delete_connection_icon("conn-bridge")
    assert dto.custom_icon_data_url is None
    with pytest.raises(HTTPException) as missing:
        await icon_routes.delete_connection_icon("conn-gone")
    assert missing.value.status_code == 404


def test_both_icon_routes_are_registered_behind_the_host_credential():
    from api.routes.connections.routes import router

    methods = {(route.path, method): route for route in router.routes for method in getattr(route, "methods", set()) if route.path.endswith(("/icon", "/icon/clear"))}
    assert set(methods) == {("/settings/connections/{connection_id}/icon", "POST"), ("/settings/connections/{connection_id}/icon/clear", "POST")}
    assert all(route.dependencies for route in methods.values())


# --- the agent's set_connection_icon action -----------------------------------------------------


@pytest.mark.asyncio
async def test_the_user_is_asked_about_the_exact_address_before_anything_is_fetched(approvals, stored, fetches):
    seen_at_approval: List[int] = []
    original = _RecordingApprovalService.request_approval

    async def spying(self, command, context=None):
        seen_at_approval.append(len(fetches))
        return await original(self, command, context)

    _RecordingApprovalService.request_approval = spying  # type: ignore[method-assign]
    try:
        result = await action_module.set_connection_icon_action("conn-bridge", ADDRESS)
    finally:
        _RecordingApprovalService.request_approval = original  # type: ignore[method-assign]

    assert result["ok"] is True and result["result"]["status"] == "icon_set"
    assert seen_at_approval == [0]
    command, context = _requests(approvals)[0]
    assert command == f'set-connection-icon "Bridge"\naddress: {ADDRESS}'
    assert context["source"] == action_module.SET_ICON_APPROVAL_SOURCE
    assert context["execution_type"] == "mcp_connection_setup"
    assert context["require_explicit_approval"] is True
    assert context["purpose_source"] == "basil"
    assert ADDRESS in context["purpose"] and context["purpose"].endswith("Nothing is fetched until you approve.")
    assert _record(stored).custom_icon_data_url == PNG_DATA_URL


@pytest.mark.asyncio
async def test_a_declined_icon_is_never_fetched_and_the_agent_is_told_not_to_insist(approvals, stored, fetches):
    approvals.approve = False

    result = await action_module.set_connection_icon_action("conn-bridge", ADDRESS)

    assert result["ok"] is False and result["error"]["kind"] == "permission_denied"
    assert fetches == []
    assert _record(stored).custom_icon_data_url is None


@pytest.mark.asyncio
@pytest.mark.parametrize("connection_id, source, kind", [(None, ADDRESS, "invalid_arguments"), ("conn-bridge", None, "invalid_arguments"), ("conn-bridge", "http://assets.example.org/logo.png", "invalid_arguments"), ("conn-gone", ADDRESS, "not_found")])
async def test_a_request_that_cannot_work_is_refused_without_asking_the_user(approvals, stored, fetches, connection_id, source, kind):
    result = await action_module.set_connection_icon_action(connection_id, source)

    assert result["ok"] is False and result["error"]["kind"] == kind
    assert _requests(approvals) == []
    assert fetches == []


@pytest.mark.asyncio
async def test_an_approved_icon_that_fails_the_checks_changes_nothing_and_tells_the_agent_why(approvals, stored, fetches):
    fetches.state["result"] = None

    result = await action_module.set_connection_icon_action("conn-bridge", ADDRESS)

    assert result["ok"] is False and result["error"]["kind"] == "invalid_arguments"
    assert "Nothing was changed" in result["error"]["message"] and "redirect" in result["error"]["message"]
    assert _record(stored).custom_icon_data_url is None


@pytest.mark.asyncio
async def test_an_inline_image_is_described_on_the_card_not_printed(approvals, stored, fetches):
    await action_module.set_connection_icon_action("conn-bridge", PNG_DATA_URL)

    command, context = _requests(approvals)[0]
    assert PNG_DATA_URL not in command and PNG_DATA_URL not in context["purpose"]
    assert "supplied inline" in command


@pytest.mark.asyncio
async def test_the_catalog_tool_dispatches_and_describes_the_action(approvals, stored, fetches):
    raw = await external_catalog_tool._external_catalog_impl(action="set_connection_icon", connection_id="conn-bridge", icon_source=ADDRESS)

    assert json.loads(raw)["result"]["status"] == "icon_set"
    schema = external_catalog_tool.ExternalCatalogInput.model_json_schema()
    assert "set_connection_icon" in schema["properties"]["action"]["enum"]
    assert "icon_source" in schema["properties"]
    assert "set_connection_icon" in external_catalog_tool.create_external_catalog_tool().description


# --- nothing brand-specific is embedded in the icon pipeline ------------------------------------


def test_the_icon_pipeline_names_no_service_it_has_no_official_connector_for():
    root = Path(service.__file__).resolve().parents[2]
    files = [
        root / "services" / "mcp_connectors" / "connection_icon_service.py",
        root / "services" / "agent_processing" / "tools" / "external_services" / "external_catalog" / "set_connection_icon.py",
        root / "routes" / "connections" / "icon_routes.py",
    ]
    for path in files:
        text = path.read_text(encoding="utf-8").lower()
        assert "whatsapp" not in text and "linkedin" not in text, path.name
