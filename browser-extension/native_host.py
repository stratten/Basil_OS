#!/usr/bin/env python3
"""Chrome/Edge/Firefox Native Messaging host for the Basil Browser Bridge WebExtension.

Speaks Chrome's standard 4-byte little-endian length-prefixed UTF-8 JSON framing on
stdin/stdout and proxies tab inspection / script execution requests from Basil's loopback API.
"""

from __future__ import annotations

import json
import struct
import sys
from typing import Any, Dict, Optional


def read_native_message(stream=None) -> Optional[Dict[str, Any]]:
    src = sys.stdin.buffer if stream is None else stream
    raw_len = src.read(4)
    if len(raw_len) < 4:
        return None
    msg_len = struct.unpack("<I", raw_len)[0]
    if msg_len == 0 or msg_len > 16 * 1024 * 1024:
        return None
    payload = src.read(msg_len)
    if len(payload) < msg_len:
        return None
    return json.loads(payload.decode("utf-8"))


def write_native_message(message: Dict[str, Any], stream=None) -> None:
    dst = sys.stdout.buffer if stream is None else stream
    encoded = json.dumps(message, separators=(",", ":")).encode("utf-8")
    dst.write(struct.pack("<I", len(encoded)))
    dst.write(encoded)
    dst.flush()


def main() -> int:
    while True:
        msg = read_native_message()
        if msg is None:
            return 0
        if msg.get("method") == "bridge.ping":
            write_native_message({"id": msg.get("id"), "result": {"ok": True, "host": "com.basil.browser_bridge"}})
        else:
            write_native_message(
                {
                    "id": msg.get("id"),
                    "result": {"received": True, "method": msg.get("method")},
                }
            )


if __name__ == "__main__":
    raise SystemExit(main())
