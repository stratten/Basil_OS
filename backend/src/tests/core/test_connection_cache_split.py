"""Cached MCP server data lives in one file per connection, not in preferences.json."""

from __future__ import annotations

import json
import logging
import os
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest

from api.core.models import preferences as preferences_module
from api.core.models.preference_models.connection_cache import (
    connection_cache_path,
    delete_connection_cache,
)
from api.core.models.preferences import MCPCachedTool, MCPConnectionRecord, Preferences

CACHE_KEYS = {"cached_tools", "last_tool_refresh_at", "server_name", "server_instructions", "server_icon_data_url"}


@pytest.fixture()
def settings_dir(monkeypatch, tmp_path: Path) -> Path:
    directory = tmp_path / ".basil" / "config"
    monkeypatch.setattr(preferences_module, "SETTINGS_DIR", directory)
    monkeypatch.setattr(preferences_module, "SETTINGS_FILE", directory / "preferences.json")
    return directory


def _record(name: str, tool_count: int = 3) -> MCPConnectionRecord:
    return MCPConnectionRecord(
        friendly_name=name,
        server_url=f"https://{name.lower()}.example/mcp",
        cached_tools=[
            MCPCachedTool(name=f"tool_{index}", description="d", input_schema={"type": "object", "x": "y" * 50})
            for index in range(tool_count)
        ],
        last_tool_refresh_at=datetime(2026, 12, 8, 9, 30, 0),
        server_name=f"{name} server",
        server_instructions="Use for testing.",
        server_icon_data_url="data:image/png;base64,AAAA",
        tool_policies={"tool_0": "always_ask"},
    )


def _save(records: list[MCPConnectionRecord]) -> Preferences:
    preferences = Preferences()
    preferences.connections.mcp_connections = records
    preferences.save()
    return preferences


def _stored_records(settings_dir: Path) -> list[dict]:
    return json.loads((settings_dir / "preferences.json").read_text())["connections"]["mcp_connections"]


def test_cache_fields_go_to_a_per_connection_file_and_not_to_preferences_json(settings_dir: Path) -> None:
    record = _record("Linear")
    _save([record])

    stored = _stored_records(settings_dir)[0]
    assert CACHE_KEYS.isdisjoint(stored.keys())
    assert stored["friendly_name"] == "Linear"
    assert stored["tool_policies"] == {"tool_0": "always_ask"}
    cache = json.loads(connection_cache_path(settings_dir, record.id).read_text())
    assert [tool["name"] for tool in cache["cached_tools"]] == ["tool_0", "tool_1", "tool_2"]
    assert cache["server_name"] == "Linear server"
    assert cache["connection_id"] == record.id


def test_load_restores_the_cache_into_the_record(settings_dir: Path) -> None:
    record = _record("Linear")
    _save([record])

    loaded = Preferences.load().connections.mcp_connections[0]

    assert loaded.id == record.id
    assert [tool.name for tool in loaded.cached_tools] == ["tool_0", "tool_1", "tool_2"]
    assert loaded.cached_tools[0].input_schema == record.cached_tools[0].input_schema
    assert loaded.last_tool_refresh_at == record.last_tool_refresh_at
    assert loaded.server_name == "Linear server"
    assert loaded.server_instructions == "Use for testing."
    assert loaded.server_icon_data_url == "data:image/png;base64,AAAA"


def test_inline_data_from_an_older_file_is_migrated_once_with_a_backup(settings_dir: Path) -> None:
    record = _record("Linear")
    legacy = Preferences()
    legacy.connections.mcp_connections = [record]
    settings_dir.mkdir(parents=True)
    legacy_text = legacy.model_dump_json()
    (settings_dir / "preferences.json").write_text(legacy_text)
    assert "cached_tools" in legacy_text

    loaded = Preferences.load()

    assert [tool.name for tool in loaded.connections.mcp_connections[0].cached_tools] == ["tool_0", "tool_1", "tool_2"]
    assert CACHE_KEYS.isdisjoint(_stored_records(settings_dir)[0].keys())
    assert connection_cache_path(settings_dir, record.id).exists()
    backup = settings_dir / "preferences.json.pre-connection-cache-split.bak"
    assert backup.read_text() == legacy_text

    again = Preferences.load()

    assert [tool.name for tool in again.connections.mcp_connections[0].cached_tools] == ["tool_0", "tool_1", "tool_2"]
    assert backup.read_text() == legacy_text


def test_the_cache_file_wins_over_stale_inline_data(settings_dir: Path) -> None:
    record = _record("Linear", tool_count=1)
    _save([record])
    stale = json.loads((settings_dir / "preferences.json").read_text())
    stale["connections"]["mcp_connections"][0]["cached_tools"] = [{"name": "stale_tool"}]
    (settings_dir / "preferences.json").write_text(json.dumps(stale))

    loaded = Preferences.load().connections.mcp_connections[0]

    assert [tool.name for tool in loaded.cached_tools] == ["tool_0"]


def test_an_unchanged_cache_file_is_not_rewritten_by_a_later_save(settings_dir: Path) -> None:
    first, second = _record("Linear"), _record("GitHub")
    preferences = _save([first, second])
    first_path = connection_cache_path(settings_dir, first.id)
    second_path = connection_cache_path(settings_dir, second.id)
    first_stamp = os.stat(first_path).st_mtime_ns
    second_stamp = os.stat(second_path).st_mtime_ns

    preferences.transcription.language = "fr"
    preferences.save()
    assert os.stat(first_path).st_mtime_ns == first_stamp
    assert os.stat(second_path).st_mtime_ns == second_stamp

    preferences.connections.mcp_connections[0].cached_tools = []
    preferences.save()
    assert os.stat(first_path).st_mtime_ns != first_stamp
    assert os.stat(second_path).st_mtime_ns == second_stamp
    assert json.loads(first_path.read_text())["cached_tools"] == []


def test_saving_never_deletes_another_cache_file(settings_dir: Path) -> None:
    orphan = connection_cache_path(settings_dir, "no-such-connection")
    orphan.parent.mkdir(parents=True)
    orphan.write_text("{}")

    _save([_record("Linear")])

    assert orphan.exists()


def test_delete_connection_cache_removes_the_file_and_tolerates_a_missing_one(settings_dir: Path) -> None:
    record = _record("Linear")
    _save([record])
    path = connection_cache_path(settings_dir, record.id)
    assert path.exists()

    delete_connection_cache(settings_dir, record.id)
    delete_connection_cache(settings_dir, record.id)

    assert not path.exists()


def test_an_unreadable_cache_file_is_ignored_and_the_connection_still_loads(settings_dir: Path, caplog) -> None:
    record = _record("Linear")
    _save([record])
    connection_cache_path(settings_dir, record.id).write_text("{ not json")

    with caplog.at_level(logging.ERROR):
        loaded = Preferences.load()

    connection = loaded.connections.mcp_connections[0]
    assert connection.id == record.id
    assert connection.friendly_name == "Linear"
    assert connection.cached_tools == []


def test_a_connection_id_with_path_characters_cannot_leave_the_cache_directory(settings_dir: Path) -> None:
    path = connection_cache_path(settings_dir, "../../evil/../id")

    assert path.parent == settings_dir / "caches" / "mcp_tools"
    assert "/" not in path.name


def test_a_cache_write_failure_does_not_stop_the_preferences_save(monkeypatch, settings_dir: Path) -> None:
    from api.core.models.preference_models import connection_cache

    def failing_write(path, text):
        raise OSError("disk full")

    monkeypatch.setattr(connection_cache, "atomic_write_text", failing_write)

    preferences = Preferences()
    preferences.connections.mcp_connections = [_record("Linear")]
    preferences.transcription.language = "fr"
    preferences.save()

    stored = json.loads((settings_dir / "preferences.json").read_text())
    assert stored["transcription"]["language"] == "fr"
    assert stored["connections"]["mcp_connections"][0]["friendly_name"] == "Linear"


@pytest.mark.asyncio
async def test_deleting_a_connection_through_the_route_removes_its_cache_file(monkeypatch, settings_dir: Path) -> None:
    from api.routes.connections import routes

    record = _record("Linear")
    _save([record])
    path = connection_cache_path(settings_dir, record.id)
    assert path.exists()

    async def no_log_rows(connection_id: str) -> None:
        return None

    async def no_token_push(connection_id: str) -> None:
        return None

    knowledge_service = SimpleNamespace(mcp_call_log_repository=SimpleNamespace(delete_for_connection=no_log_rows))
    monkeypatch.setattr(routes, "_push_token_delete_to_swift", no_token_push)

    result = await routes.delete_connection(record.id, knowledge_service=knowledge_service)

    assert result["status"] == "deleted"
    assert not path.exists()
    assert Preferences.load().connections.mcp_connections == []
