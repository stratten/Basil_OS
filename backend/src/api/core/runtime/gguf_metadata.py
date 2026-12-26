"""Read the small metadata of a GGUF file without materializing its tokenizer.

The ``gguf`` package's ``GGUFReader`` builds a numpy memmap view for every value in the header, including the tokenizer's hundreds of thousands of strings and merges. That is pure Python work that holds the GIL for seconds, which starved the backend's event loop on every local model load and, together with the stall watchdog, froze the backend.

This reader walks the same header with ``struct`` over a memory map. It keeps scalars, strings, and short numeric arrays (per-layer head counts), and steps over string arrays and long arrays without building anything. The parsed result is cached per file, so a load plan that asks several times parses the header once.
"""

from __future__ import annotations

import mmap
import os
import struct
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

GGUF_MAGIC = b"GGUF"
SUPPORTED_VERSIONS = (2, 3)
HEADER_BYTES = 24
MAX_NUMERIC_ARRAY_ITEMS = 4096
CACHE_LIMIT = 8

STRING_TYPE = 8
ARRAY_TYPE = 9
SCALAR_FORMATS = {0: "B", 1: "b", 2: "H", 3: "h", 4: "I", 5: "i", 6: "f", 7: "?", 10: "Q", 11: "q", 12: "d"}

MetadataValue = Union[int, float, bool, str, List[Union[int, float, bool]]]


class GgufMetadataError(ValueError):
    """The file is not a GGUF version 2 or 3 file, or its header is truncated or malformed."""


_cache: "OrderedDict[Tuple[str, int, int], Dict[str, MetadataValue]]" = OrderedDict()
_cache_lock = threading.Lock()


def _skip_string(buffer: Any, offset: int) -> int:
    (length,) = struct.unpack_from("<Q", buffer, offset)
    end = offset + 8 + length
    if end > len(buffer):
        raise GgufMetadataError("a string runs past the end of the file")
    return end


def _read_string(buffer: Any, offset: int) -> Tuple[str, int]:
    end = _skip_string(buffer, offset)
    return bytes(buffer[offset + 8 : end]).decode("utf-8", errors="replace"), end


def _read_array(buffer: Any, offset: int) -> Tuple[Optional[List[Union[int, float, bool]]], int]:
    """Return the values of a short numeric array, or None for every array that is skipped, with the offset after it."""
    element_type, count = struct.unpack_from("<IQ", buffer, offset)
    offset += 12
    if element_type == STRING_TYPE:
        for _ in range(count):
            offset = _skip_string(buffer, offset)
        return None, offset
    if element_type == ARRAY_TYPE:
        for _ in range(count):
            _skipped, offset = _read_array(buffer, offset)
        return None, offset
    code = SCALAR_FORMATS.get(element_type)
    if code is None:
        raise GgufMetadataError(f"unsupported array element type {element_type}")
    end = offset + struct.calcsize(code) * count
    if end > len(buffer):
        raise GgufMetadataError("an array runs past the end of the file")
    if count > MAX_NUMERIC_ARRAY_ITEMS:
        return None, end
    return list(struct.unpack_from(f"<{count}{code}", buffer, offset)), end


def _read_value(buffer: Any, offset: int, value_type: int) -> Tuple[Optional[MetadataValue], int]:
    if value_type == STRING_TYPE:
        return _read_string(buffer, offset)
    if value_type == ARRAY_TYPE:
        return _read_array(buffer, offset)
    code = SCALAR_FORMATS.get(value_type)
    if code is None:
        raise GgufMetadataError(f"unsupported value type {value_type}")
    (value,) = struct.unpack_from(f"<{code}", buffer, offset)
    return value, offset + struct.calcsize(code)


def _parse(path: Path) -> Dict[str, MetadataValue]:
    with open(path, "rb") as handle:
        if os.fstat(handle.fileno()).st_size < HEADER_BYTES:
            raise GgufMetadataError("the file is too small to hold a GGUF header")
        with mmap.mmap(handle.fileno(), 0, access=mmap.ACCESS_READ) as buffer:
            if buffer[:4] != GGUF_MAGIC:
                raise GgufMetadataError("the file does not start with the GGUF magic number")
            try:
                version, _tensor_count, kv_count = struct.unpack_from("<IQQ", buffer, 4)
                if version not in SUPPORTED_VERSIONS:
                    raise GgufMetadataError(f"unsupported GGUF version {version}")
                metadata: Dict[str, MetadataValue] = {}
                offset = HEADER_BYTES
                for _ in range(kv_count):
                    key, offset = _read_string(buffer, offset)
                    (value_type,) = struct.unpack_from("<I", buffer, offset)
                    value, offset = _read_value(buffer, offset + 4, value_type)
                    if value is not None:
                        metadata[key] = value
            except struct.error as exc:
                raise GgufMetadataError(f"the header is truncated: {exc}") from exc
            return metadata


def read_gguf_metadata(model_path: Union[Path, str]) -> Dict[str, MetadataValue]:
    """Return the file's metadata keys in file order, parsing the header once per file version.

    Raises ``OSError`` when the file cannot be read and ``GgufMetadataError`` when it is not a readable GGUF file. The returned dict is a copy the caller may change.
    """
    path = Path(model_path)
    stat = path.stat()
    key = (str(path.resolve()), stat.st_size, stat.st_mtime_ns)
    with _cache_lock:
        cached = _cache.get(key)
        if cached is not None:
            _cache.move_to_end(key)
            return dict(cached)
    metadata = _parse(path)
    with _cache_lock:
        _cache[key] = metadata
        while len(_cache) > CACHE_LIMIT:
            _cache.popitem(last=False)
    return dict(metadata)


def first_number(value: Any) -> Optional[int]:
    """The value as an int when it is a number or a list that starts with one, else None."""
    if isinstance(value, list):
        value = value[0] if value else None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return int(value)


def number_list(value: Any) -> Optional[List[int]]:
    """The value as a list of ints when it is a number or a list of numbers, else None."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return [int(value)]
    if isinstance(value, list) and all(isinstance(item, (int, float)) and not isinstance(item, bool) for item in value):
        return [int(item) for item in value]
    return None
