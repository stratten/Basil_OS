"""Canonical JSON, hashing and timestamps for substrate protocol v1 (Companion 2)."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Any

MAX_SAFE_INTEGER = 2**53 - 1
MAX_DEPTH = 64


class CanonicalizationError(ValueError):
    """Raised when a value cannot be written as canonical protocol JSON."""


def _check_value(value: Any, path: str, depth: int = 0) -> None:
    if value is None or isinstance(value, (bool, str)):
        return
    if isinstance(value, int):
        if abs(value) > MAX_SAFE_INTEGER:
            raise CanonicalizationError(f"integer outside the safe range at {path}")
        return
    if isinstance(value, float):
        raise CanonicalizationError(f"floating-point number at {path}")
    if isinstance(value, (list, tuple)):
        if depth + 1 > MAX_DEPTH:
            raise CanonicalizationError(f"nesting deeper than {MAX_DEPTH} at {path}")
        for index, item in enumerate(value):
            _check_value(item, f"{path}[{index}]", depth + 1)
        return
    if isinstance(value, dict):
        if depth + 1 > MAX_DEPTH:
            raise CanonicalizationError(f"nesting deeper than {MAX_DEPTH} at {path}")
        for key, item in value.items():
            if not isinstance(key, str):
                raise CanonicalizationError(f"non-string object key at {path}")
            _check_value(item, f"{path}.{key}", depth + 1)
        return
    raise CanonicalizationError(f"unsupported type {type(value).__name__} at {path}")


def canonical_json_bytes(value: Any) -> bytes:
    """UTF-8 bytes with keys sorted by code point, no whitespace, no floats, no ASCII escaping."""
    _check_value(value, "$")
    try:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    except UnicodeEncodeError as exc:
        raise CanonicalizationError("string is not valid Unicode") from exc


def _reject_duplicate_keys(pairs: list) -> dict:
    keys = [key for key, _ in pairs]
    if len(set(keys)) != len(keys):
        raise CanonicalizationError("duplicate object key")
    return dict(pairs)


def loads_strict(text: str) -> Any:
    """json.loads that refuses duplicate object keys, so every language reads the same document. Floats and out-of-range integers are refused later by canonical_json_bytes."""
    return json.loads(text, object_pairs_hook=_reject_duplicate_keys)


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def format_timestamp(moment: datetime) -> str:
    """ISO-8601 UTC with exactly three fractional digits and a trailing Z."""
    if moment.tzinfo is None:
        raise CanonicalizationError("naive datetime")
    utc = moment.astimezone(timezone.utc)
    return utc.strftime("%Y-%m-%dT%H:%M:%S.") + f"{utc.microsecond // 1000:03d}Z"


def now_timestamp() -> str:
    return format_timestamp(datetime.now(timezone.utc))


def parse_timestamp(text: str) -> datetime:
    """Strict inverse of format_timestamp. Raises CanonicalizationError for any other shape."""
    if not isinstance(text, str) or len(text) != 24 or not text.isascii() or text[19] != "." or text[-1] != "Z":
        raise CanonicalizationError("timestamp must look like 2026-12-25T23:04:05.123Z")
    try:
        parsed = datetime.strptime(text, "%Y-%m-%dT%H:%M:%S.%fZ")
    except ValueError as exc:
        raise CanonicalizationError("timestamp is not a valid date") from exc
    if not text[20:23].isdigit():
        raise CanonicalizationError("timestamp fraction must be three digits")
    return parsed.replace(tzinfo=timezone.utc)
