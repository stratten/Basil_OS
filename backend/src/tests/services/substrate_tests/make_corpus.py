"""Generates the cross-language conformance corpus (Companion 17). Python is the reference reader; every other implementation must reproduce each expectation exactly.

Run from backend/src/tests/services with PYTHONPATH=backend/src: python -m substrate_tests.make_corpus <output.json>
"""

from __future__ import annotations

import base64
import copy
import json
import sys
from typing import Any, Dict, List, Optional

from api.services.substrate.canonical import CanonicalizationError, canonical_json_bytes, loads_strict, sha256_hex
from api.services.substrate.crypto import SigningKey, b64encode
from api.services.substrate.envelope import ContentKey, build_document, encryption_aad, read_document
from api.services.substrate.layout import match_path

from .test_protocol_core import VECTOR_ENVELOPE_CANONICAL
from .helpers import (
    CMD_ID,
    EXECUTOR_ID,
    OTHER_ID,
    PHONE_ID,
    TS,
    TS_LATER,
    VECTOR_ACTION,
    VECTOR_ACTION_HASH,
    VECTOR_PUBLIC_KEY,
    VECTOR_SEED_HEX,
    VECTOR_SIGNATURE,
    DictKeys,
    command_body,
    make_peer,
    peer_card_body,
    task_state_body,
)

CONTENT_KEY = bytes(range(100, 132))
CONTENT_KEY_ID = "k1"
FILE_ID = "55555555-5555-4555-8555-555555555555"


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


class SeenFixture:
    def __init__(self, row: Optional[tuple]) -> None:
        self.row = row

    def get_seen(self, path: str):
        return self.row

    def record_seen(self, *args) -> None:
        return None


class Contents:
    def key_for(self, key_id: str) -> Optional[bytes]:
        return CONTENT_KEY if key_id == CONTENT_KEY_ID else None


def canonical_cases() -> List[Dict[str, Any]]:
    texts: List[tuple] = [
        ("empty object", b"{}"),
        ("whitespace is dropped", b' { "b" : 1 , "a" : [ true , null ] } '),
        ("keys sort by code point not UTF-16", '{"\U0001F600":1,"\uffff":2,"a":3}'.encode("utf-8")),
        ("keys sort by scalar for combining forms", '{"e\u0301":1,"\u00e9":2}'.encode("utf-8")),
        ("control characters are escaped", b'{"a":"\\u0001\\u001f\\n\\r\\t\\b\\f\\"\\\\\\/"}'),
        ("delete and line separator stay raw", '{"a":"\x7f\u2028\u2029"}'.encode("utf-8")),
        ("astral and escaped astral are the same", b'{"a":"\\ud83d\\ude00"}'),
        ("non-ASCII is not escaped", '{"a":"h\u00e9llo \u2603"}'.encode("utf-8")),
        ("negative zero is zero", b"[-0]"),
        ("largest safe integer", b"[9007199254740991,-9007199254740991]"),
        ("integer above the safe range", b"[9007199254740992]"),
        ("float is refused", b"[1.0]"),
        ("exponent is refused", b"[1e2]"),
        ("NaN is refused", b"[NaN]"),
        ("leading zero is refused", b"[01]"),
        ("duplicate key is refused", b'{"a":1,"a":2}'),
        ("duplicate key after normalization is two keys", '{"\u00e9":1,"e\u0301":2}'.encode("utf-8")),
        ("lone high surrogate is refused", b'["\\ud800"]'),
        ("lone low surrogate is refused", b'["\\udc00"]'),
        ("raw control character in a string is refused", b'["a\x01b"]'),
        ("invalid UTF-8 is refused", b'["\xff"]'),
        ("byte order mark is refused", b'\xef\xbb\xbf{"a":1}'),
        ("trailing data is refused", b'{"a":1} x'),
        ("trailing comma is refused", b"[1,]"),
        ("single quotes are refused", b"{'a':1}"),
        ("empty input is refused", b""),
        ("depth 64 is allowed", b"[" * 64 + b"]" * 64),
        ("depth 65 is refused", b"[" * 65 + b"]" * 65),
        ("bare scalar is allowed", b'"x"'),
    ]
    cases = []
    for name, raw in texts:
        try:
            value = loads_strict(raw.decode("utf-8"))
            expect = {"canonical_b64": b64(canonical_json_bytes(value))}
        except (ValueError, UnicodeDecodeError, RecursionError, CanonicalizationError):
            expect = {"error": True}
        cases.append({"name": name, "input_b64": b64(raw), "expect": expect})
    return cases


def layout_cases() -> List[Dict[str, Any]]:
    paths = [
        "manifest.json",
        f"peers/{PHONE_ID}.json",
        f"heartbeats/{EXECUTOR_ID}.json",
        f"index/{EXECUTOR_ID}.json",
        "tasks/task-0001/state.json",
        "tasks/task-0001/turns/0001.json",
        "tasks/task-0001/turns/1.json",
        f"inbox/{EXECUTOR_ID}/{PHONE_ID}/{CMD_ID}.json",
        f"receipts/{EXECUTOR_ID}/{CMD_ID}.json",
        "meetings/m1/bundle.json",
        f"meetings/m1/derived/{OTHER_ID}/bundle.json",
        "meetings/m1/files/audio.m4a",
        "meetings/m1/files/a..b.m4a",
        f"meetings/m1/derived/{OTHER_ID}/files/t.txt",
        f"keys/{PHONE_ID}/{EXECUTOR_ID}.json",
        f"offers/{EXECUTOR_ID}.json",
        f"offers/{PHONE_ID.upper()}.json",
        "offers/readme.json",
        f"snapshots/{PHONE_ID}/s1/manifest.json",
        "manifest.json\n",
        "tasks/task-0001/state.json\n",
        "tasks/task 1/state.json",
        "tasks/task-0001/state (conflicted copy).json",
        "tasks/../state.json",
        "/manifest.json",
        "tasks//state.json",
        "tasks/\u00e9/state.json",
        f"peers/{PHONE_ID.upper()}.json",
        "peers/11111111-1111-1111-8111-111111111111.json",
        "tasks/-bad/state.json",
        "tasks/" + "a" * 129 + "/state.json",
        "tasks/" + "a" * 128 + "/state.json",
        "peers/readme.txt",
        "",
    ]
    cases = []
    for path in paths:
        found = match_path(path)
        expect = None
        if found is not None:
            expect = {
                "kind": found.kind,
                "doc_type": found.doc_type,
                "path_writer": found.path_writer_peer_id,
                "expected_doc_id": found.expected_doc_id,
                "executor": found.executor_peer_id,
                "task": found.task_id,
                "meeting": found.meeting_id,
            }
        cases.append({"path": path, "expect": expect})
    return cases


def meeting_body() -> dict:
    return {
        "meeting_id": "m1",
        "origin_peer_id": OTHER_ID,
        "origin_platform": "ios",
        "name": "Standup",
        "started_at": TS,
        "ended_at": None,
        "duration_ms": 1000,
        "files": [{"name": "audio.m4a", "kind": "audio", "size_bytes": 10, "sha256": "a" * 64}],
        "has_audio": True,
    }


class _CountingNonce:
    """Makes AES-GCM nonces reproducible so regenerating the corpus yields identical bytes."""

    def __init__(self) -> None:
        self.counter = 0

    def __call__(self, size: int) -> bytes:
        self.counter += 1
        return self.counter.to_bytes(size, "big")


def build_cases() -> List[Dict[str, Any]]:
    from api.services.substrate import crypto as crypto_module

    original = crypto_module.os.urandom
    crypto_module.os.urandom = _CountingNonce()
    try:
        return _build_cases()
    finally:
        crypto_module.os.urandom = original


def _build_cases() -> List[Dict[str, Any]]:
    executor = make_peer(EXECUTOR_ID, 3)
    phone = make_peer(PHONE_ID, 2)
    other = make_peer(OTHER_ID, 4)
    peers = {executor.peer_id: executor, phone.peer_id: phone, other.peer_id: other}
    keys = DictKeys(executor, phone, other)
    cases: List[Dict[str, Any]] = []

    def signed(path: str, doc_type: str, doc_id: str, writer, body: dict, revision: int = 1, content_key: Optional[ContentKey] = None) -> bytes:
        return build_document(
            doc_type=doc_type, doc_id=doc_id, writer_peer_id=writer.peer_id, revision=revision, body=body,
            signing_key=writer.key, published_at=TS, content_key=content_key,
        ).data

    def resign(raw: bytes, writer, mutate) -> bytes:
        envelope = json.loads(raw)
        mutate(envelope)
        unsigned = {k: v for k, v in envelope.items() if k != "sig"}
        envelope["sig"] = {"alg": "ed25519", "kid": envelope["writer_peer_id"], "value": b64encode(writer.key.sign(canonical_json_bytes(unsigned)))}
        return canonical_json_bytes(envelope)

    def add(name: str, path: str, raw: bytes, intent: str, *, seen: Optional[tuple] = None, with_content_key: bool = False, drop_key_for: Optional[str] = None) -> None:
        key_map = dict(keys.keys)
        if drop_key_for:
            key_map.pop(drop_key_for, None)

        class Directory:
            def public_key_b64(self, peer_id: str):
                return key_map.get(peer_id)

        outcome = read_document(path, raw, keys=Directory(), seen=SeenFixture(seen) if seen else None, content_keys=Contents() if with_content_key else None)
        actual = "ok" if outcome.ok else outcome.reason.value
        assert actual == intent, f"{name}: intended {intent} but Python produced {actual} ({outcome.detail})"
        expect: Dict[str, Any] = {"ok": outcome.ok}
        if outcome.ok:
            document = outcome.document
            expect.update(
                doc_type=document.doc_type, doc_id=document.doc_id, writer=document.writer_peer_id, revision=document.revision,
                envelope_sha256=document.envelope_sha256, body_sha256=sha256_hex(canonical_json_bytes(document.body)),
            )
        else:
            expect["reason"] = outcome.reason.value
        cases.append(
            {
                "name": name, "path": path, "raw_b64": b64(raw), "keys": key_map,
                "content_keys": {CONTENT_KEY_ID: b64(CONTENT_KEY)} if with_content_key else {},
                "seen": {"revision": seen[0], "sha256": seen[1]} if seen else None,
                "expect": expect,
            }
        )

    state_path = "tasks/task-0001/state.json"
    state_raw = signed(state_path, "task_state", "task-0001", executor, task_state_body())
    add("valid task state", state_path, state_raw, "ok")
    add("valid task state, same revision and same bytes seen before", state_path, state_raw, "ok", seen=(1, read_document(state_path, state_raw, keys=keys).document.envelope_sha256))
    add("task state older than the last seen revision", state_path, state_raw, "rollback", seen=(2, "00"))
    add("task state same revision, different content", state_path, state_raw, "equivocation", seen=(1, "0" * 64))
    tricky = task_state_body(title="e\u0301 \u00e9 \U0001F600 \u2028 \x7f \" \\ /")
    add("valid task state with tricky text", state_path, signed(state_path, "task_state", "task-0001", executor, tricky), "ok")
    add("valid revision 2 task state", state_path, signed(state_path, "task_state", "task-0001", executor, task_state_body(), revision=2), "ok")
    add("tampered title breaks the signature", state_path, state_raw.replace(b"Build the site", b"Build the sitf"), "bad_signature")
    add("unknown writer key", state_path, state_raw, "unknown_key", drop_key_for=EXECUTOR_ID)
    add("not JSON", state_path, b"{not json", "malformed")
    add("invalid UTF-8", state_path, b"\xff\xfe", "malformed")
    add("byte order mark", state_path, b"\xef\xbb\xbf" + state_raw, "malformed")
    add("duplicate envelope key", state_path, state_raw[:-1] + b',"revision":1}', "malformed")
    add("array instead of object", state_path, b"[]", "malformed")
    add("too large", f"heartbeats/{EXECUTOR_ID}.json", b" " * (1024 * 2 + 4096 + 1), "too_large")
    add("exactly at the size limit is parsed, then malformed", f"heartbeats/{EXECUTOR_ID}.json", b" " * (1024 * 2 + 4096), "malformed")
    add("conflicted copy path", "tasks/task-0001/state (conflicted copy).json", state_raw, "bad_path")
    add("reserved path", f"snapshots/{PHONE_ID}/s1/manifest.json", state_raw, "reserved_or_raw")
    add("raw file path", "meetings/m1/files/audio.m4a", b"\x00\x01", "reserved_or_raw")
    add("doc id differs from path", "tasks/task-0002/state.json", state_raw, "writer_mismatch")
    add("kelvin sign is not the letter K", "tasks/taskK/state.json", signed("tasks/taskK/state.json", "task_state", "taskK", executor, task_state_body(task_id="taskK")).replace(b'"doc_id":"taskK"', b'"doc_id":"task\xe2\x84\xaa"'), "writer_mismatch")
    add("type differs from path", "tasks/task-0001/state.json", resign(state_raw, executor, lambda e: e.update(doc_type="receipt")), "type_mismatch")
    add("unsupported protocol", state_path, resign(state_raw, executor, lambda e: e.update(protocol=2)), "unsupported_protocol")
    add("revision zero", state_path, resign(state_raw, executor, lambda e: e.update(revision=0)), "malformed")
    add("revision as string", state_path, resign(state_raw, executor, lambda e: e.update(revision="1")), "malformed")
    add("bad published_at", state_path, resign(state_raw, executor, lambda e: e.update(published_at="2026-12-25 23:04:05")), "malformed")
    add("published_at with second 60", state_path, resign(state_raw, executor, lambda e: e.update(published_at="2026-12-25T23:04:60.123Z")), "malformed")
    add("float in body", state_path, state_raw.replace(b'"total":1', b'"total":1.5'), "malformed")
    add("missing envelope field", state_path, resign(state_raw, executor, lambda e: e.pop("enc")), "malformed")
    add("signature kid differs from writer", state_path, resign(state_raw, executor, lambda e: None).replace(f'"kid":"{EXECUTOR_ID}"'.encode(), f'"kid":"{PHONE_ID}"'.encode()), "bad_signature")
    add("signature algorithm differs", state_path, resign(state_raw, executor, lambda e: None).replace(b'"alg":"ed25519"', b'"alg":"rsa"'), "bad_signature")
    add("schema invalid: waiting kind", state_path, resign(state_raw, executor, lambda e: e["body"]["waiting"][0].update(kind="launch_missiles")), "schema_invalid")
    add("schema invalid: unhashable enum value", state_path, resign(state_raw, executor, lambda e: e["body"]["waiting"][0].update(kind=["approval"])), "schema_invalid")
    add("schema invalid: body owner is not the writer", state_path, resign(state_raw, executor, lambda e: e["body"]["task"].update(owner_peer_id=PHONE_ID)), "schema_invalid")
    add("schema invalid: title too long", state_path, resign(state_raw, executor, lambda e: e["body"]["task"].update(title="x" * 501)), "schema_invalid")
    add("title of 500 astral characters is allowed", state_path, resign(state_raw, executor, lambda e: e["body"]["task"].update(title="\U0001F600" * 500)), "ok")
    add("title of 501 astral characters is too long", state_path, resign(state_raw, executor, lambda e: e["body"]["task"].update(title="\U0001F600" * 501)), "schema_invalid")

    command_path = f"inbox/{EXECUTOR_ID}/{PHONE_ID}/{CMD_ID}.json"
    command_raw = signed(command_path, "command", CMD_ID, phone, command_body())
    add("valid command", command_path, command_raw, "ok")
    add("command written by the wrong peer for its path", f"inbox/{EXECUTOR_ID}/{OTHER_ID}/{CMD_ID}.json", command_raw, "writer_mismatch")
    add("command revision 2", command_path, resign(command_raw, phone, lambda e: e.update(revision=2)), "malformed")
    add("command expires before it is issued", command_path, resign(command_raw, phone, lambda e: e["body"].update(expires_at=TS)), "schema_invalid")
    add("command expires more than seven days out", command_path, resign(command_raw, phone, lambda e: e["body"].update(expires_at="2027-01-05T23:04:05.123Z")), "schema_invalid")
    add("command with an unknown type", command_path, resign(command_raw, phone, lambda e: e["body"].update(type="format_disk")), "schema_invalid")

    peer_path = f"peers/{PHONE_ID}.json"
    add("valid peer card", peer_path, signed(peer_path, "peer_card", PHONE_ID, phone, peer_card_body(phone)), "ok")
    add("peer card for another peer's path", f"peers/{OTHER_ID}.json", signed(peer_path, "peer_card", PHONE_ID, phone, peer_card_body(phone)), "writer_mismatch")
    add("peer card with duplicate roles", peer_path, resign(signed(peer_path, "peer_card", PHONE_ID, phone, peer_card_body(phone)), phone, lambda e: e["body"].update(roles=["controller", "controller"])), "schema_invalid")

    receipt_body = {"cmd_id": CMD_ID, "issuer_peer_id": PHONE_ID, "status": "applied", "reason_code": None, "message": "", "result": {}, "applied_at": TS}
    receipt_path = f"receipts/{EXECUTOR_ID}/{CMD_ID}.json"
    receipt_raw = signed(receipt_path, "receipt", CMD_ID, executor, receipt_body)
    add("valid receipt", receipt_path, receipt_raw, "ok")
    add("applied receipt with a reason", receipt_path, resign(receipt_raw, executor, lambda e: e["body"].update(reason_code="expired")), "schema_invalid")
    add("rejected receipt without a reason", receipt_path, resign(receipt_raw, executor, lambda e: e["body"].update(status="rejected")), "schema_invalid")

    index_body = {
        "executor_peer_id": EXECUTOR_ID,
        "tasks": [{"task_id": "task-0001", "title": "Build", "status": "running", "updated_at": TS, "waiting_count": 0, "waiting_kinds": [], "origin_platform": "macos", "state_revision": 3}],
        "truncated": False,
    }
    index_path = f"index/{EXECUTOR_ID}.json"
    add("valid executor index", index_path, signed(index_path, "executor_index", EXECUTOR_ID, executor, index_body), "ok")
    page_body = {"task_id": "task-0001", "page": 1, "turns": [{"turn_id": "t1", "role": "user", "text": "hi", "at": TS}]}
    page_path = "tasks/task-0001/turns/0001.json"
    add("valid turn page", page_path, signed(page_path, "turn_page", "task-0001:0001", executor, page_body), "ok")
    heartbeat_path = f"heartbeats/{EXECUTOR_ID}.json"
    add("valid heartbeat", heartbeat_path, signed(heartbeat_path, "heartbeat", EXECUTOR_ID, executor, {"peer_id": EXECUTOR_ID, "alive_at": TS, "app_version": "1"}), "ok")
    manifest_body = {"substrate_id": "s1", "created_at": TS, "created_by_peer_id": EXECUTOR_ID, "min_protocol": 1, "max_protocol": 1, "encryption": "aes-256-gcm"}
    add("valid manifest", "manifest.json", signed("manifest.json", "manifest", "s1", executor, manifest_body), "ok")
    bundle_path = "meetings/m1/derived/" + OTHER_ID + "/bundle.json"
    add("valid derived meeting bundle", bundle_path, signed(bundle_path, "meeting_bundle", "m1", other, meeting_body()), "ok")
    bad_bundle = meeting_body()
    bad_bundle["files"][0]["name"] = "a/b.m4a"
    add("meeting file name with a slash", bundle_path, resign(signed(bundle_path, "meeting_bundle", "m1", other, meeting_body()), other, lambda e: e["body"].update(files=bad_bundle["files"])), "schema_invalid")

    choice_item = {
        "item_id": "chk-1", "kind": "checklist_decision", "summary": "Pick one", "detail": "", "risk": "unknown",
        "action_hash": "a" * 64, "expected_revision": 2, "created_at": TS, "expires_at": None,
        "options": [{"value": "yes", "label": "Yes"}, {"value": "no", "label": "No \u00e9"}],
    }
    field_item = {
        "item_id": "pi-1", "kind": "provider_interaction", "summary": "Provider needs input", "detail": "", "risk": "unknown",
        "action_hash": "b" * 64, "expected_revision": 1, "created_at": TS, "expires_at": None,
        "fields": [
            {"name": "region", "label": "Region", "required": True, "kind": "choice", "choices": ["us", "eu"]},
            {"name": "note", "label": "Note", "required": False, "kind": "text", "choices": []},
        ],
    }

    def with_waiting(item):
        body = task_state_body()
        body["waiting"] = [item]
        return body

    add("task state with checklist options", state_path, signed(state_path, "task_state", "task-0001", executor, with_waiting(choice_item)), "ok")
    add("task state with provider interaction fields", state_path, signed(state_path, "task_state", "task-0001", executor, with_waiting(field_item)), "ok")

    def bad_state(mutate):
        item = copy.deepcopy(choice_item)
        mutate(item)
        return resign(signed(state_path, "task_state", "task-0001", executor, with_waiting(choice_item)), executor, lambda e: e["body"].update(waiting=[item]))

    add("options on an approval are refused", state_path, bad_state(lambda i: i.update(kind="approval")), "schema_invalid")
    add("fields on a checklist decision are refused", state_path, bad_state(lambda i: i.update(fields=[])), "schema_invalid")
    add("too many options", state_path, bad_state(lambda i: i.update(options=[{"value": str(n), "label": "x"} for n in range(26)])), "schema_invalid")
    add("option value must not be empty", state_path, bad_state(lambda i: i.update(options=[{"value": "", "label": "x"}])), "schema_invalid")
    add("option label too long", state_path, bad_state(lambda i: i.update(options=[{"value": "a", "label": "x" * 201}])), "schema_invalid")

    def bad_field(mutate):
        item = copy.deepcopy(field_item)
        mutate(item["fields"][0])
        return resign(signed(state_path, "task_state", "task-0001", executor, with_waiting(field_item)), executor, lambda e: e["body"].update(waiting=[item]))

    add("choice field without choices", state_path, bad_field(lambda f: f.update(choices=[])), "schema_invalid")
    add("text field with choices", state_path, bad_field(lambda f: f.update(kind="text")), "schema_invalid")
    add("field kind is unknown", state_path, bad_field(lambda f: f.update(kind="password")), "schema_invalid")
    add("field required is not a boolean", state_path, bad_field(lambda f: f.update(required="yes")), "schema_invalid")

    offer_body = {
        "executor_peer_id": EXECUTOR_ID, "executor_sign_public_key_b64": executor.key.public_key_b64(), "agree_public_key_b64": None,
        "nonce": "AAAAAAAAAAAAAAAAAAAAAA", "expires_at": TS_LATER, "trust_level": "confirm", "display_name": "Studio Mac", "substrate_id": "s1",
    }
    offer_path = f"offers/{EXECUTOR_ID}.json"
    offer_raw = signed(offer_path, "pairing_offer", EXECUTOR_ID, executor, offer_body)
    add("valid pairing offer", offer_path, offer_raw, "ok")
    add("pairing offer revision 2", offer_path, signed(offer_path, "pairing_offer", EXECUTOR_ID, executor, offer_body, revision=2), "ok")
    add("pairing offer for another executor's path", f"offers/{OTHER_ID}.json", offer_raw, "writer_mismatch")
    add("pairing offer with an unknown trust level", offer_path, resign(offer_raw, executor, lambda e: e["body"].update(trust_level="anyone")), "schema_invalid")
    add("pairing offer with a short nonce", offer_path, resign(offer_raw, executor, lambda e: e["body"].update(nonce="short")), "schema_invalid")
    add("pairing offer naming a different executor", offer_path, resign(offer_raw, executor, lambda e: e["body"].update(executor_peer_id=OTHER_ID)), "schema_invalid")

    grant_body = {
        "writer_peer_id": EXECUTOR_ID, "recipient_peer_id": PHONE_ID, "key_id": CONTENT_KEY_ID,
        "ephemeral_public_key_b64": b64(bytes(range(32))), "nonce_b64": b64(bytes(range(12))), "wrapped_key_b64": b64(bytes(range(48))),
    }
    grant_path = f"keys/{EXECUTOR_ID}/{PHONE_ID}.json"
    grant_raw = signed(grant_path, "key_grant", PHONE_ID, executor, grant_body)
    add("valid key grant", grant_path, grant_raw, "ok")
    add("key grant for another recipient's path", f"keys/{EXECUTOR_ID}/{OTHER_ID}.json", grant_raw, "writer_mismatch")
    add("key grant written by a peer that is not the named writer", f"keys/{PHONE_ID}/{PHONE_ID}.json", grant_raw, "writer_mismatch")
    add("key grant naming a different writer in its body", grant_path, resign(grant_raw, executor, lambda e: e["body"].update(writer_peer_id=OTHER_ID)), "schema_invalid")

    pair_path = f"inbox/{EXECUTOR_ID}/{PHONE_ID}/{CMD_ID}.json"
    pair_args = {"nonce": "AAAAAAAAAAAAAAAAAAAAAA", "proof": b64(bytes(range(64))), "code_mac": b64(bytes(range(32))), "agree_public_key_b64": None}
    pair_body = command_body(type="pair", args=pair_args, binds={"item_id": None, "action_hash": None, "state_revision": None}, task_id=None)
    pair_raw = signed(pair_path, "command", CMD_ID, phone, pair_body)
    add("valid pair command", pair_path, pair_raw, "ok")
    add("pair command without a nonce", pair_path, resign(pair_raw, phone, lambda e: e["body"]["args"].pop("nonce")), "schema_invalid")
    add("pair command with a short nonce", pair_path, resign(pair_raw, phone, lambda e: e["body"]["args"].update(nonce="x")), "schema_invalid")
    add("pair command with a null code mac", pair_path, resign(pair_raw, phone, lambda e: e["body"]["args"].update(code_mac=None)), "ok")
    answer_body = command_body(type="answer_provider_interaction", args={"outcome": "accept", "values": {"region": "us"}}, task_id="task-0001")
    add("provider interaction answer command", pair_path, signed(pair_path, "command", CMD_ID, phone, answer_body), "ok")

    content_key = ContentKey(CONTENT_KEY_ID, CONTENT_KEY)
    encrypted_raw = signed(state_path, "task_state", "task-0001", executor, task_state_body(), content_key=content_key)
    add("valid encrypted task state", state_path, encrypted_raw, "ok", with_content_key=True)
    add("encrypted task state without the content key", state_path, encrypted_raw, "decrypt_failed")
    add("encrypted with an unknown key id", state_path, resign(encrypted_raw, executor, lambda e: e["enc"].update(kid="k2")), "decrypt_failed", with_content_key=True)
    other_aad = encryption_aad("task_state", "task-0002", EXECUTOR_ID, 1)
    from api.services.substrate.crypto import encrypt_body

    swapped = encrypt_body(CONTENT_KEY, CONTENT_KEY_ID, canonical_json_bytes(task_state_body()), other_aad)
    add("ciphertext bound to another document", state_path, resign(encrypted_raw, executor, lambda e: e.update(enc=swapped)), "decrypt_failed", with_content_key=True)
    add("both body and enc present", state_path, resign(encrypted_raw, executor, lambda e: e.update(body=task_state_body())), "malformed", with_content_key=True)
    return cases


def build_corpus() -> Dict[str, Any]:
    return {
        "corpus_version": 1,
        "vector": {
            "seed_hex": VECTOR_SEED_HEX,
            "public_key_b64": VECTOR_PUBLIC_KEY,
            "action": VECTOR_ACTION,
            "action_hash": VECTOR_ACTION_HASH,
            "signature_b64": VECTOR_SIGNATURE,
            "signed_envelope_b64": b64(VECTOR_ENVELOPE_CANONICAL.encode("utf-8")),
        },
        "canonical": canonical_cases(),
        "layout": layout_cases(),
        "read": build_cases(),
    }


def render(corpus: Dict[str, Any]) -> str:
    return json.dumps(corpus, indent=1, sort_keys=True, ensure_ascii=True) + "\n"


if __name__ == "__main__":
    target = sys.argv[1]
    with open(target, "w", encoding="utf-8") as handle:
        handle.write(render(build_corpus()))
    print(f"wrote {target}")
