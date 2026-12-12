"""Per-connection cache files for the data each MCP server advertises, kept out of preferences.json.

The tool list, instructions, icon, and name of a connected MCP server are derived from the live server and can be rebuilt by refreshing the connection, so they do not belong in the file that holds the user's preferences. They live in ``caches/mcp_tools/<connection-id>.json`` next to the preferences file.
"""

from __future__ import annotations

import logging
from datetime import datetime
from pathlib import Path
from typing import Any, List, Optional
from urllib.parse import quote

from pydantic import BaseModel, Field

from .atomic_json_io import atomic_write_text
from .execution_and_connections import MCPCachedTool

CACHE_SCHEMA_VERSION = 1
CACHE_DIRECTORY_PARTS = ("caches", "mcp_tools")
CACHE_FIELD_NAMES = (
    "cached_tools",
    "last_tool_refresh_at",
    "server_name",
    "server_instructions",
    "server_icon_data_url",
)

# Passed to Preferences.model_dump_json(exclude=...) so preferences.json never carries the cache fields.
PREFERENCES_EXCLUDE = {"connections": {"mcp_connections": {"__all__": set(CACHE_FIELD_NAMES)}}}


class MCPConnectionCache(BaseModel):
    """What one cache file holds."""

    schema_version: int = CACHE_SCHEMA_VERSION
    connection_id: str
    cached_tools: List[MCPCachedTool] = Field(default_factory=list)
    last_tool_refresh_at: Optional[datetime] = None
    server_name: Optional[str] = None
    server_instructions: Optional[str] = None
    server_icon_data_url: Optional[str] = None


def connection_cache_path(settings_dir: Path, connection_id: str) -> Path:
    """Return the cache file for a connection; the id is percent-encoded so it can never leave the directory."""
    return settings_dir.joinpath(*CACHE_DIRECTORY_PARTS, f"{quote(connection_id or '_', safe='')}.json")


def _record_has_cache_data(record: Any) -> bool:
    return bool(
        record.cached_tools
        or record.last_tool_refresh_at
        or record.server_name
        or record.server_instructions
        or record.server_icon_data_url
    )


def _cache_from_record(record: Any) -> MCPConnectionCache:
    return MCPConnectionCache(
        connection_id=record.id,
        cached_tools=record.cached_tools,
        last_tool_refresh_at=record.last_tool_refresh_at,
        server_name=record.server_name,
        server_instructions=record.server_instructions,
        server_icon_data_url=record.server_icon_data_url,
    )


def hydrate_connection_caches(preferences: Any, settings_dir: Path, logger: logging.Logger) -> bool:
    """Fill each connection record's cache fields from its cache file.

    A record with no cache file keeps whatever it already holds, which is the inline data of a preferences file written before the split. Returns True when any record carried inline cache data, which tells the caller to save once so the data moves into cache files.
    """
    inline_data_found = False
    for record in preferences.connections.mcp_connections:
        if _record_has_cache_data(record):
            inline_data_found = True
        path = connection_cache_path(settings_dir, record.id)
        if not path.exists():
            continue
        try:
            cache = MCPConnectionCache.model_validate_json(path.read_text(encoding="utf-8"))
        except Exception as error:
            logger.error(f"❌ Ignoring unreadable MCP tool cache {path}: {error}")
            continue
        record.cached_tools = cache.cached_tools
        record.last_tool_refresh_at = cache.last_tool_refresh_at
        record.server_name = cache.server_name
        record.server_instructions = cache.server_instructions
        record.server_icon_data_url = cache.server_icon_data_url
    return inline_data_found


def write_connection_caches(preferences: Any, settings_dir: Path, logger: logging.Logger) -> None:
    """Write each connection's cache file, skipping files whose content is unchanged.

    A failure on one file is logged and does not stop the others or the preferences save that follows: the cache can be rebuilt by refreshing the connection.
    """
    for record in preferences.connections.mcp_connections:
        path = connection_cache_path(settings_dir, record.id)
        try:
            if not _record_has_cache_data(record) and not path.exists():
                continue
            text = _cache_from_record(record).model_dump_json()
            if path.exists() and path.read_text(encoding="utf-8") == text:
                continue
            atomic_write_text(path, text)
        except Exception as error:
            logger.error(f"❌ Could not write MCP tool cache {path}: {error}", exc_info=True)


def delete_connection_cache(settings_dir: Path, connection_id: str) -> None:
    """Remove a connection's cache file; a missing file is not an error."""
    try:
        connection_cache_path(settings_dir, connection_id).unlink()
    except FileNotFoundError:
        pass
