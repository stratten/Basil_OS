"""Offer-based pairing, the code MAC, attempt limits, folder-access enrollment, and encrypted-mode key grants."""

import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from api.services.substrate.crypto import CryptoError, b64encode
from api.services.substrate.envelope import ContentKey
from api.services.substrate.keygrants import (
    ContentKeyring,
    build_key_grant_body,
    generate_agreement_key,
    open_key_grant_body,
)
from api.services.substrate.pairing import PairingService, compute_code_mac, proof_message
from api.services.substrate.schemas import validate_body
from api.services.substrate.store import SubstrateStore

from .helpers import EXECUTOR_ID, OTHER_ID, PHONE_ID, make_peer
from .test_store_and_identity import FakeVault


class Clock:
    def __init__(self) -> None:
        self.now = datetime(2026, 12, 26, 12, 0, tzinfo=timezone.utc)

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def setup(tmp_path):
    clock = Clock()
    store = SubstrateStore(tmp_path / "substrate.sqlite3")
    store.ensure_schema()
    executor = make_peer(EXECUTOR_ID, 3)
    phone = make_peer(PHONE_ID, 2)
    service = PairingService(store, EXECUTOR_ID, executor.key.public_key_b64(), clock=clock)
    return clock, store, executor, phone, service


def pair_args(phone, executor, session, *, code=None, nonce=None, agree=None):
    nonce = nonce or session.nonce
    args = {
        "nonce": nonce,
        "proof": b64encode(phone.key.sign(proof_message(nonce, EXECUTOR_ID))),
        "code_mac": None if code is None else compute_code_mac(code, phone.key.public_key_b64(), executor.key.public_key_b64(), nonce),
        "agree_public_key_b64": agree,
    }
    return args


def evaluate(service, phone, args, peer_id=PHONE_ID, cmd="c1"):
    return service.evaluate(
        command_id=cmd, issuer_peer_id=peer_id, issuer_display_name="Test phone", issuer_platform="ios",
        issuer_sign_public_key_b64=phone.key.public_key_b64(), args=args,
    )


def test_confirm_pairing_needs_code_then_desktop_confirmation(setup):
    _, store, executor, phone, service = setup
    session = service.start("confirm")
    assert len(session.code) == 6 and session.code.isdigit()
    decision = evaluate(service, phone, pair_args(phone, executor, session, code=session.code))
    assert decision.outcome == "pending" and store.get_trusted_peer(PHONE_ID) is None
    assert service.active_session() is None, "a confirm session is single use"
    assert service.confirm(decision.request_id) is not None
    peer = store.get_trusted_peer(PHONE_ID)
    assert peer.roles == ("controller",) and "pair" not in peer.allowed_commands and "approve" in peer.allowed_commands


def test_wrong_code_is_rejected_and_three_failures_close_the_session(setup):
    _, store, executor, phone, service = setup
    session = service.start("confirm")
    wrong = "000000" if session.code != "000000" else "111111"
    for attempt in range(3):
        decision = evaluate(service, phone, pair_args(phone, executor, session, code=wrong))
        assert (decision.outcome, decision.reason_code) == ("rejected", "policy_denied")
    assert service.active_session() is None
    late = evaluate(service, phone, pair_args(phone, executor, session, code=session.code))
    assert late.reason_code == "unknown_peer"
    assert store.get_trusted_peer(PHONE_ID) is None


def test_missing_code_mac_in_confirm_mode_is_rejected(setup):
    _, _, executor, phone, service = setup
    session = service.start("confirm")
    assert evaluate(service, phone, pair_args(phone, executor, session)).reason_code == "policy_denied"


def test_wrong_nonce_expired_session_and_bad_proof(setup):
    clock, _, executor, phone, service = setup
    assert evaluate(service, phone, {"nonce": "x" * 22, "proof": "AA=="}).reason_code == "unknown_peer"
    session = service.start("confirm")
    assert evaluate(service, phone, pair_args(phone, executor, session, code=session.code, nonce="y" * 22)).reason_code == "unknown_peer"
    forged = pair_args(phone, executor, session, code=session.code)
    forged["proof"] = b64encode(make_peer(OTHER_ID, 9).key.sign(proof_message(session.nonce, EXECUTOR_ID)))
    assert evaluate(service, phone, forged).reason_code == "bad_signature"
    clock.now += timedelta(minutes=6)
    assert evaluate(service, phone, pair_args(phone, executor, session, code=session.code)).reason_code == "unknown_peer"


def test_denied_and_expired_confirmations_do_not_enroll(setup):
    clock, store, executor, phone, service = setup
    session = service.start("confirm")
    decision = evaluate(service, phone, pair_args(phone, executor, session, code=session.code))
    assert service.deny(decision.request_id) is not None
    assert store.get_trusted_peer(PHONE_ID) is None
    session = service.start("confirm")
    decision = evaluate(service, phone, pair_args(phone, executor, session, code=session.code), cmd="c2")
    clock.now += timedelta(minutes=6)
    assert [item.command_id for item in service.expire_pending()] == ["c2"]
    assert service.confirm(decision.request_id) is None and store.get_trusted_peer(PHONE_ID) is None


def test_folder_access_enrolls_without_code_and_audits(setup):
    _, store, executor, phone, service = setup
    session = service.start("folder_access")
    assert session.code is None
    agree_private, agree_public = generate_agreement_key()
    decision = evaluate(service, phone, pair_args(phone, executor, session, agree=agree_public))
    assert decision.outcome == "enrolled" and store.get_trusted_peer(PHONE_ID) is not None
    assert store.get_agreement_key(PHONE_ID) == agree_public
    assert [row["event"] for row in store.list_audit()][0] == "peer_auto_enrolled"
    assert service.active_session() is session, "the standing offer stays open for the next phone"


def test_enrolled_and_revoked_peers_cannot_pair_again(setup):
    _, store, executor, phone, service = setup
    session = service.start("folder_access")
    evaluate(service, phone, pair_args(phone, executor, session))
    assert evaluate(service, phone, pair_args(phone, executor, session)).reason_code == "command_not_allowed"
    store.revoke_peer(PHONE_ID)
    assert evaluate(service, phone, pair_args(phone, executor, session)).reason_code == "revoked_peer"


def test_offer_body_is_a_valid_document_and_hides_the_code(setup):
    _, _, _, _, service = setup
    assert service.offer_body("Mac", "sub-1") is None
    session = service.start("confirm")
    body = service.offer_body("Mac", "sub-1")
    validate_body("pairing_offer", body)
    assert session.code not in str(body)


def test_key_grant_round_trip_and_tamper_detection():
    private, public = generate_agreement_key()
    key = ContentKey("kid-1", bytes(range(32)))
    body = build_key_grant_body(key, EXECUTOR_ID, PHONE_ID, public)
    validate_body("key_grant", body)
    assert open_key_grant_body(body, private) == key
    _, other_public = generate_agreement_key()
    other_private, _ = generate_agreement_key()
    with pytest.raises(CryptoError):
        open_key_grant_body(body, other_private)
    with pytest.raises(CryptoError):
        open_key_grant_body({**body, "recipient_peer_id": OTHER_ID}, private)
    with pytest.raises(CryptoError):
        open_key_grant_body({**body, "key_id": "kid-2"}, private)
    assert build_key_grant_body(key, EXECUTOR_ID, PHONE_ID, public)["wrapped_key_b64"] != body["wrapped_key_b64"], "fresh ephemeral key each time"


@pytest.mark.asyncio
async def test_keyring_persists_rotates_and_keeps_old_keys():
    vault = FakeVault()
    keyring = ContentKeyring(vault)
    await keyring.load()
    assert keyring.current() is None
    first = await keyring.create_current()
    second = await keyring.create_current()
    assert first.key_id != second.key_id and keyring.current() == second
    reloaded = ContentKeyring(vault)
    await reloaded.load()
    assert reloaded.current() == second and reloaded.key_for(first.key_id) == first.key
    await reloaded.disable()
    again = ContentKeyring(vault)
    await again.load()
    assert again.current() is None and again.key_for(second.key_id) == second.key
    corrupt = ContentKeyring(FakeVault(entries={"substrateContentKeys": "not json"}))
    await corrupt.load()
    assert corrupt.current() is None
