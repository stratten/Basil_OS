"""Shared fixtures for the substrate tests: fixed peers, in-memory key directory and seen ledger, and body builders."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Optional, Tuple

from api.services.substrate.canonical import canonical_json_bytes, sha256_hex
from api.services.substrate.crypto import SigningKey

EXECUTOR_ID = "33333333-3333-4333-8333-333333333333"
PHONE_ID = "22222222-2222-4222-8222-222222222222"
OTHER_ID = "44444444-4444-4444-8444-444444444444"
CMD_ID = "11111111-1111-4111-8111-111111111111"
VECTOR_SEED_HEX = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"
VECTOR_PUBLIC_KEY = "A6EHv/POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg="
VECTOR_ACTION = {
    "approval_id": "appr-0001",
    "command": "rm -rf ./build",
    "risk_level": "high",
    "task_id": "task-0001",
    "working_directory": "/Users/example/project",
}
VECTOR_ACTION_HASH = "60936ecb799a5573ac5ae62c8a8ab4babd41e5afba5c353a084ce82a59c66544"
VECTOR_SIGNATURE = "Jct3XMsO2EeuzKei5km7U30eqMiCmQQPozx8wWIn1uCIxWtu5r8qheGj5+U2aF37Acw1CKFLcG2d6mvM9VHIAA=="
TS = "2026-12-25T23:04:05.123Z"
TS_LATER = "2026-12-26T23:04:05.123Z"


@dataclass
class Peer:
    peer_id: str
    key: SigningKey


def make_peer(peer_id: str, seed_byte: int) -> Peer:
    return Peer(peer_id, SigningKey.from_seed(bytes([seed_byte]) * 32))


class DictKeys:
    def __init__(self, *peers: Peer) -> None:
        self.keys: Dict[str, str] = {peer.peer_id: peer.key.public_key_b64() for peer in peers}

    def public_key_b64(self, peer_id: str) -> Optional[str]:
        return self.keys.get(peer_id)


class MemorySeen:
    def __init__(self) -> None:
        self.rows: Dict[str, Tuple[int, str]] = {}

    def get_seen(self, doc_path: str) -> Optional[Tuple[int, str]]:
        return self.rows.get(doc_path)

    def record_seen(self, doc_path: str, writer_peer_id: str, revision: int, envelope_sha256: str) -> None:
        self.rows[doc_path] = (revision, envelope_sha256)


def vector_action_hash() -> str:
    return sha256_hex(canonical_json_bytes(VECTOR_ACTION))


def command_body(cmd_id: str = CMD_ID, issuer: str = PHONE_ID, executor: str = EXECUTOR_ID, **overrides) -> dict:
    body = {
        "args": {"note": "", "remember": False},
        "binds": {"action_hash": VECTOR_ACTION_HASH, "item_id": "appr-0001", "state_revision": 7},
        "cmd_id": cmd_id,
        "executor_peer_id": executor,
        "expires_at": TS_LATER,
        "issued_at": TS,
        "issuer_peer_id": issuer,
        "task_id": "task-0001",
        "type": "approve",
    }
    body.update(overrides)
    return body


def peer_card_body(peer: Peer, roles=("controller",), platform: str = "ios") -> dict:
    return {
        "peer_id": peer.peer_id,
        "display_name": "Test device",
        "platform": platform,
        "roles": list(roles),
        "capabilities": {
            "os_version": "1",
            "app_version": "1",
            "protocol_versions": [1],
            "tools": [],
            "local_models": [],
            "can_run_shell": False,
        },
        "sign_public_key_b64": peer.key.public_key_b64(),
        "agree_public_key_b64": None,
    }


def task_state_body(owner: str = EXECUTOR_ID, task_id: str = "task-0001", **task_overrides) -> dict:
    task = {
        "task_id": task_id,
        "root_task_id": task_id,
        "title": "Build the site",
        "status": "waiting_for_approval",
        "created_at": TS,
        "updated_at": TS,
        "owner_peer_id": owner,
        "origin_peer_id": owner,
        "origin_platform": "macos",
    }
    task.update(task_overrides)
    return {
        "task": task,
        "waiting": [
            {
                "item_id": "appr-0001",
                "kind": "approval",
                "summary": "Run a command",
                "detail": "rm -rf ./build",
                "risk": "high",
                "action_hash": VECTOR_ACTION_HASH,
                "expected_revision": 7,
                "created_at": TS,
                "expires_at": None,
            }
        ],
        "turns": {"total": 1, "recent": [{"turn_id": "t1", "role": "user", "text": "hello", "at": TS}], "older_pages": 0},
        "checklist": {"open_count": 0, "items": []},
        "links": [],
        "result": {"summary": None, "artifacts": []},
        "controls": {
            "can_pause": True,
            "can_resume": False,
            "can_cancel": True,
            "can_send_note": True,
            "can_retry": False,
            "can_answer": True,
        },
    }
