"""SQLite repository package for the Global Entity Graph and Shared Work Ledger."""

from .merge import merge_entities_locked
from .repository import (
    EntityGraphError,
    EntityGraphPermissionError,
    EntityGraphRepository,
    normalize_alias,
    normalize_attr_key,
)

__all__ = [
    "EntityGraphError",
    "EntityGraphPermissionError",
    "EntityGraphRepository",
    "merge_entities_locked",
    "normalize_alias",
    "normalize_attr_key",
]
