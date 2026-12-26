"""Canonical JSON, the Companion 2 conformance vector, and the signed envelope read protocol."""

import json

import pytest

from api.services.substrate.canonical import (
    CanonicalizationError,
    canonical_json_bytes,
    format_timestamp,
    parse_timestamp,
    sha256_hex,
)
from api.services.substrate.crypto import SigningKey, b64encode, verify_signature
from api.services.substrate.envelope import (
    ContentKey,
    DocumentTooLarge,
    IgnoreReason,
    build_document,
    read_document,
)
from api.services.substrate.schemas import SchemaError

from .helpers import (
    CMD_ID,
    EXECUTOR_ID,
    OTHER_ID,
    PHONE_ID,
    TS,
    VECTOR_ACTION,
    VECTOR_ACTION_HASH,
    VECTOR_PUBLIC_KEY,
    VECTOR_SEED_HEX,
    VECTOR_SIGNATURE,
    DictKeys,
    MemorySeen,
    command_body,
    make_peer,
    peer_card_body,
    task_state_body,
)

INBOX_PATH = f"inbox/{EXECUTOR_ID}/{PHONE_ID}/{CMD_ID}.json"
VECTOR_ENVELOPE_CANONICAL = (
    '{"body":{"args":{"note":"","remember":false},"binds":{"action_hash":"60936ecb799a5573ac5ae62c8a8ab4babd41e5afba5c353a084ce82a59c66544",'
    '"item_id":"appr-0001","state_revision":7},"cmd_id":"11111111-1111-4111-8111-111111111111",'
    '"executor_peer_id":"33333333-3333-4333-8333-333333333333","expires_at":"2026-12-26T23:04:05.123Z",'
    '"issued_at":"2026-12-25T23:04:05.123Z","issuer_peer_id":"22222222-2222-4222-8222-222222222222","task_id":"task-0001","type":"approve"},'
    '"doc_id":"11111111-1111-4111-8111-111111111111","doc_type":"command","enc":null,"protocol":1,"published_at":"2026-12-25T23:04:05.123Z",'
    '"revision":1,"writer_peer_id":"22222222-2222-4222-8222-222222222222"}'
)


def phone():
    return make_peer(PHONE_ID, 7)


def test_conformance_vector_matches_companion_2():
    key = SigningKey.from_seed(bytes.fromhex(VECTOR_SEED_HEX))
    assert key.public_key_b64() == VECTOR_PUBLIC_KEY
    assert sha256_hex(canonical_json_bytes(VECTOR_ACTION)) == VECTOR_ACTION_HASH
    envelope = {
        "protocol": 1,
        "doc_type": "command",
        "doc_id": CMD_ID,
        "writer_peer_id": PHONE_ID,
        "revision": 1,
        "published_at": TS,
        "body": command_body(),
        "enc": None,
    }
    canonical = canonical_json_bytes(envelope)
    assert canonical.decode("utf-8") == VECTOR_ENVELOPE_CANONICAL
    assert len(canonical) == 662
    assert b64encode(key.sign(canonical)) == VECTOR_SIGNATURE
    assert verify_signature(VECTOR_PUBLIC_KEY, canonical, VECTOR_SIGNATURE)


def test_canonical_sorts_by_code_point_and_keeps_unicode():
    assert canonical_json_bytes({"b": 1, "a": {"z": 1, "\u00e9": 2, "A": 3}}) == '{"a":{"A":3,"z":1,"\u00e9":2},"b":1}'.encode("utf-8")
    assert canonical_json_bytes({"\U0001f600": 1, "\uffff": 2}).decode("utf-8") == '{"\uffff":2,"\U0001f600":1}'


@pytest.mark.parametrize("value", [{"a": 1.5}, [1.0], {"a": float("nan")}, {"a": 2**53}, {1: "x"}, {"a": {1, 2}}, {"a": "\ud800"}])
def test_canonical_rejects_floats_unsafe_integers_and_odd_types(value):
    with pytest.raises(CanonicalizationError):
        canonical_json_bytes(value)


def test_timestamps_are_strict():
    assert parse_timestamp(TS).year == 2026
    assert format_timestamp(parse_timestamp(TS)) == TS
    for bad in ["2026-12-25T23:04:05Z", "2026-12-25T23:04:05.12Z", "2026-12-25T23:04:05.1234Z", "2026-12-25 23:04:05.123Z", "2026-13-25T23:04:05.123Z", 5, None]:
        with pytest.raises(CanonicalizationError):
            parse_timestamp(bad)


def signed_command(peer=None, **body_overrides):
    peer = peer or phone()
    return build_document(
        doc_type="command", doc_id=CMD_ID, writer_peer_id=peer.peer_id, revision=1,
        body=command_body(**body_overrides), signing_key=peer.key, published_at=TS,
    )


def test_build_and_read_round_trip():
    p = phone()
    doc = signed_command(p)
    out = read_document(INBOX_PATH, doc.data, keys=DictKeys(p))
    assert out.ok and out.document.body["type"] == "approve" and out.document.writer_peer_id == PHONE_ID
    assert doc.body_sha256 == sha256_hex(canonical_json_bytes(command_body()))


def test_reads_vector_signed_document_byte_for_byte():
    key = SigningKey.from_seed(bytes.fromhex(VECTOR_SEED_HEX))
    envelope = json.loads(VECTOR_ENVELOPE_CANONICAL)
    envelope["sig"] = {"alg": "ed25519", "kid": PHONE_ID, "value": VECTOR_SIGNATURE}
    keys = DictKeys()
    keys.keys[PHONE_ID] = key.public_key_b64()
    out = read_document(INBOX_PATH, canonical_json_bytes(envelope), keys=keys)
    assert out.ok


@pytest.mark.parametrize(
    "mutate,reason",
    [
        (lambda e: e.update(protocol=2), IgnoreReason.UNSUPPORTED_PROTOCOL),
        (lambda e: e.update(protocol=True), IgnoreReason.UNSUPPORTED_PROTOCOL),
        (lambda e: e.update(doc_type="receipt"), IgnoreReason.TYPE_MISMATCH),
        (lambda e: e.update(writer_peer_id=OTHER_ID), IgnoreReason.WRITER_MISMATCH),
        (lambda e: e.update(doc_id=OTHER_ID), IgnoreReason.WRITER_MISMATCH),
        (lambda e: e.update(revision=2), IgnoreReason.MALFORMED),
        (lambda e: e.pop("enc"), IgnoreReason.MALFORMED),
        (lambda e: e["body"].update(type="cancel"), IgnoreReason.BAD_SIGNATURE),
        (lambda e: e["sig"].update(value=e["sig"]["value"][:-4] + "AAAA"), IgnoreReason.BAD_SIGNATURE),
        (lambda e: e["sig"].update(alg="rsa"), IgnoreReason.BAD_SIGNATURE),
        (lambda e: e["sig"].update(kid=OTHER_ID), IgnoreReason.BAD_SIGNATURE),
        (lambda e: e.update(published_at="yesterday"), IgnoreReason.MALFORMED),
    ],
)
def test_tampered_or_malformed_envelopes_are_ignored(mutate, reason):
    p = phone()
    envelope = json.loads(signed_command(p).data)
    mutate(envelope)
    out = read_document(INBOX_PATH, json.dumps(envelope).encode(), keys=DictKeys(p))
    assert not out.ok and out.reason == reason


def test_unknown_signer_and_wrong_key_are_ignored():
    p = phone()
    doc = signed_command(p)
    assert read_document(INBOX_PATH, doc.data, keys=DictKeys()).reason == IgnoreReason.UNKNOWN_KEY
    impostor = make_peer(PHONE_ID, 9)
    assert read_document(INBOX_PATH, doc.data, keys=DictKeys(impostor)).reason == IgnoreReason.BAD_SIGNATURE


def test_extra_public_keys_support_the_pairing_flow():
    p = phone()
    card = build_document(
        doc_type="peer_card", doc_id=PHONE_ID, writer_peer_id=PHONE_ID, revision=1,
        body=peer_card_body(p), signing_key=p.key, published_at=TS,
    )
    path = f"peers/{PHONE_ID}.json"
    assert read_document(path, card.data, keys=DictKeys()).reason == IgnoreReason.UNKNOWN_KEY
    assert read_document(path, card.data, keys=DictKeys(), extra_public_keys={PHONE_ID: p.key.public_key_b64()}).ok


@pytest.mark.parametrize(
    "path",
    [
        f"inbox/{EXECUTOR_ID}/{PHONE_ID}/{CMD_ID} (conflicted copy).json",
        f"inbox/{EXECUTOR_ID}/{PHONE_ID}/../{CMD_ID}.json",
        f"/inbox/{EXECUTOR_ID}/{PHONE_ID}/{CMD_ID}.json",
        f"inbox/{EXECUTOR_ID}/{PHONE_ID}/{CMD_ID}.json.tmp",
        "tasks/task 1/state.json",
        "unknown/thing.json",
        "",
    ],
)
def test_names_outside_the_layout_are_ignored(path):
    p = phone()
    assert read_document(path, signed_command(p).data, keys=DictKeys(p)).reason == IgnoreReason.BAD_PATH


def test_reserved_and_raw_paths_are_not_parsed_as_envelopes():
    p = phone()
    assert read_document(f"snapshots/{PHONE_ID}/s1/manifest.json", b"{}", keys=DictKeys(p)).reason == IgnoreReason.RESERVED_OR_RAW
    assert read_document("meetings/m1/files/audio.m4a", b"\x00", keys=DictKeys(p)).reason == IgnoreReason.RESERVED_OR_RAW


def test_oversize_and_garbage_inputs():
    p = phone()
    assert read_document(INBOX_PATH, b"x" * 40000, keys=DictKeys(p)).reason == IgnoreReason.TOO_LARGE
    for raw in (b"", b"not json", b"[]", b"\xff\xfe", b'{"a":1.5}', b"[" * 30000):
        assert read_document(INBOX_PATH, raw, keys=DictKeys(p)).reason == IgnoreReason.MALFORMED


def test_rollback_and_equivocation_protection():
    exec_peer = make_peer(EXECUTOR_ID, 3)
    keys, seen = DictKeys(exec_peer), MemorySeen()
    path = "tasks/task-0001/state.json"

    def state(revision, title):
        body = task_state_body(title=title)
        return build_document(
            doc_type="task_state", doc_id="task-0001", writer_peer_id=EXECUTOR_ID, revision=revision,
            body=body, signing_key=exec_peer.key, published_at=TS,
        ).data

    assert read_document(path, state(2, "a"), keys=keys, seen=seen).ok
    assert read_document(path, state(3, "b"), keys=keys, seen=seen).ok
    assert read_document(path, state(2, "a"), keys=keys, seen=seen).reason == IgnoreReason.ROLLBACK
    assert read_document(path, state(3, "c"), keys=keys, seen=seen).reason == IgnoreReason.EQUIVOCATION
    assert read_document(path, state(3, "b"), keys=keys, seen=seen).ok
    assert read_document(path, state(4, "d"), keys=keys, seen=seen).ok


def test_ignored_documents_do_not_advance_the_seen_ledger():
    p = phone()
    seen = MemorySeen()
    doc = signed_command(p)
    tampered = json.loads(doc.data)
    tampered["body"]["type"] = "cancel"
    assert not read_document(INBOX_PATH, json.dumps(tampered).encode(), keys=DictKeys(p), seen=seen).ok
    assert seen.rows == {}


def test_task_state_owner_must_be_the_signer():
    exec_peer = make_peer(EXECUTOR_ID, 3)
    other = make_peer(OTHER_ID, 5)
    with pytest.raises(SchemaError):
        build_document(
            doc_type="task_state", doc_id="task-0001", writer_peer_id=OTHER_ID, revision=1,
            body=task_state_body(owner=EXECUTOR_ID), signing_key=other.key,
        )
    forged = build_document(
        doc_type="task_state", doc_id="task-0001", writer_peer_id=EXECUTOR_ID, revision=1,
        body=task_state_body(owner=EXECUTOR_ID), signing_key=exec_peer.key, published_at=TS,
    )
    envelope = json.loads(forged.data)
    out = read_document("tasks/task-0001/state.json", json.dumps(envelope).encode(), keys=DictKeys(exec_peer, other))
    assert out.ok
    resigned = build_document(  # a trusted peer signing a state document that claims another peer as owner
        doc_type="task_state", doc_id="task-0001", writer_peer_id=OTHER_ID, revision=1,
        body=task_state_body(owner=OTHER_ID), signing_key=other.key, published_at=TS,
    )
    envelope = json.loads(resigned.data)
    envelope["body"]["task"]["owner_peer_id"] = EXECUTOR_ID
    assert not read_document("tasks/task-0001/state.json", json.dumps(envelope).encode(), keys=DictKeys(other)).ok


def test_writer_side_contract_violations():
    p = phone()
    with pytest.raises(SchemaError):
        build_document(doc_type="command", doc_id=CMD_ID, writer_peer_id=PHONE_ID, revision=2, body=command_body(), signing_key=p.key)
    with pytest.raises(SchemaError):
        build_document(doc_type="command", doc_id=CMD_ID, writer_peer_id=PHONE_ID, revision=1, body=command_body(type="rm_rf"), signing_key=p.key)
    with pytest.raises(SchemaError):
        build_document(doc_type="command", doc_id=CMD_ID, writer_peer_id=OTHER_ID, revision=1, body=command_body(), signing_key=p.key)
    with pytest.raises(SchemaError):
        build_document(doc_type="command", doc_id=CMD_ID, writer_peer_id=PHONE_ID, revision=1, body=command_body(expires_at="2027-12-26T23:04:05.123Z"), signing_key=p.key)
    with pytest.raises(CanonicalizationError):
        build_document(doc_type="command", doc_id=CMD_ID, writer_peer_id=PHONE_ID, revision=1, body=command_body(args={"x": 1.5}), signing_key=p.key)
    with pytest.raises(DocumentTooLarge):
        build_document(doc_type="command", doc_id=CMD_ID, writer_peer_id=PHONE_ID, revision=1, body=command_body(args={"text": "x" * 17000}), signing_key=p.key)


def test_encrypted_round_trip_and_failures():
    p = phone()
    key = ContentKey("k1", bytes(range(32)))

    class Keys:
        def __init__(self, mapping):
            self.mapping = mapping

        def key_for(self, key_id):
            return self.mapping.get(key_id)

    doc = build_document(
        doc_type="command", doc_id=CMD_ID, writer_peer_id=PHONE_ID, revision=1,
        body=command_body(), signing_key=p.key, published_at=TS, content_key=key,
    )
    envelope = json.loads(doc.data)
    assert envelope["body"] is None and envelope["enc"]["alg"] == "AES-256-GCM"
    assert b"approve" not in doc.data
    assert read_document(INBOX_PATH, doc.data, keys=DictKeys(p), content_keys=Keys({"k1": key.key})).ok
    assert read_document(INBOX_PATH, doc.data, keys=DictKeys(p)).reason == IgnoreReason.DECRYPT_FAILED
    assert read_document(INBOX_PATH, doc.data, keys=DictKeys(p), content_keys=Keys({"k1": bytes(32)})).reason == IgnoreReason.DECRYPT_FAILED
    moved = build_document(  # the same ciphertext cannot be replayed under another identity (additional authenticated data)
        doc_type="command", doc_id=OTHER_ID, writer_peer_id=PHONE_ID, revision=1,
        body=command_body(cmd_id=OTHER_ID), signing_key=p.key, published_at=TS, content_key=key,
    )
    swapped = json.loads(moved.data)
    swapped["enc"] = envelope["enc"]
    unsigned = {k: v for k, v in swapped.items() if k != "sig"}
    resigned = dict(unsigned)
    resigned["sig"] = {"alg": "ed25519", "kid": PHONE_ID, "value": b64encode(p.key.sign(canonical_json_bytes(unsigned)))}
    path = f"inbox/{EXECUTOR_ID}/{PHONE_ID}/{OTHER_ID}.json"
    assert read_document(path, json.dumps(resigned).encode(), keys=DictKeys(p), content_keys=Keys({"k1": key.key})).reason == IgnoreReason.DECRYPT_FAILED


def test_duplicate_keys_in_an_envelope_are_malformed():
    from api.services.substrate.envelope import IgnoreReason, read_document
    from .helpers import DictKeys, MemorySeen

    raw = b'{"protocol":1,"protocol":1}'
    outcome = read_document("tasks/t1/state.json", raw, keys=DictKeys(), seen=MemorySeen())
    assert outcome.reason == IgnoreReason.MALFORMED


def test_nesting_deeper_than_64_is_refused_and_64_is_allowed():
    from api.services.substrate.canonical import CanonicalizationError, canonical_json_bytes

    def nest(levels):
        value = 1
        for _ in range(levels):
            value = [value]
        return value

    assert canonical_json_bytes(nest(64)).startswith(b"[[")
    with pytest.raises(CanonicalizationError):
        canonical_json_bytes(nest(65))


def test_a_trailing_newline_in_a_path_is_not_a_layout_match():
    from api.services.substrate.layout import match_path

    assert match_path("manifest.json") is not None
    assert match_path("manifest.json\n") is None
    assert match_path("tasks/t1/state.json\n") is None


def test_timestamps_with_non_ascii_digits_or_second_60_are_refused():
    from api.services.substrate.canonical import CanonicalizationError, parse_timestamp

    parse_timestamp("2026-12-25T23:04:05.123Z")
    for bad in ("2026-12-25T23:04:05.\u0661\u0662\u0663Z", "2026-12-25T23:04:60.123Z", "2026-02-30T23:04:05.123Z", "2026-12-25T24:04:05.123Z"):
        with pytest.raises(CanonicalizationError):
            parse_timestamp(bad)


def test_unhashable_values_in_enum_fields_are_schema_errors_not_crashes():
    from api.services.substrate.schemas import SchemaError, validate_body

    body = {"cmd_id": "a", "type": ["approve"], "executor_peer_id": "e", "issuer_peer_id": "i", "task_id": None}
    with pytest.raises(SchemaError):
        validate_body("command", body)
    card = {"peer_id": "p", "display_name": "n", "platform": ["ios"], "roles": [["executor"]]}
    with pytest.raises(SchemaError):
        validate_body("peer_card", card)
    card["platform"] = "ios"
    with pytest.raises(SchemaError):
        validate_body("peer_card", card)
