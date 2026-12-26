"""The executor, publisher, pairing and encrypted mode working together over the fake transport, with a simulated phone."""

import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import pytest

from api.services.substrate.canonical import format_timestamp, now_timestamp
from api.services.substrate.crypto import b64encode
from api.services.substrate.envelope import ContentKey, build_document, read_document
from api.services.substrate.identity import LoadedIdentity
from api.services.substrate.keygrants import ContentKeyring, generate_agreement_key, open_key_grant_body
from api.services.substrate.models import PeerIdentity, TrustedPeer
from api.services.substrate.pairing import compute_code_mac, proof_message
from api.services.substrate.ports import ArtifactEntry, ChecklistEntry, DispatchResult, TaskSnapshot, TurnEntry, WaitingEntry
from api.services.substrate.projection import action_hash
from api.services.substrate.service import SubstrateService
from api.services.substrate.store import SubstrateStore
from api.services.substrate.transport.fake import FakeBackend, FakeTransport

from .helpers import DictKeys, MemorySeen, make_peer
from .test_store_and_identity import FakeVault

APPROVAL_ACTION = {"approval_id": "appr-1", "command": "ls", "risk_level": "high", "task_id": "t1", "working_directory": "/tmp"}
SECRET = "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdef"


def waiting_approval(risk: str = "high") -> WaitingEntry:
    action = dict(APPROVAL_ACTION, risk_level=risk)
    return WaitingEntry("appr-1", "approval", f"Run ls with {SECRET}", "ls -la", risk, action, 3, now_timestamp())


def snapshot(waiting=(), turns=0, status="awaiting_user_input") -> TaskSnapshot:
    stamp = now_timestamp()
    return TaskSnapshot(
        task_id="t1", title="Tidy files", status=status, created_at=stamp, updated_at=stamp, waiting=tuple(waiting),
        turns=tuple(TurnEntry(f"turn-{i}", "assistant", f"text {i}", stamp) for i in range(turns)),
        checklist=(ChecklistEntry("c1", "Step", "pending"),), artifacts=(ArtifactEntry("a1", "report.md", "file", 10),),
        can_pause=True, can_cancel=True, can_send_note=True,
    )


class FakeTasks:
    def __init__(self) -> None:
        self.snapshots: Dict[str, TaskSnapshot] = {}

    async def list_chain_ids(self) -> List[str]:
        return list(self.snapshots)

    async def snapshot(self, task_id: str) -> Optional[TaskSnapshot]:
        return self.snapshots.get(task_id)


class FakeDispatcher:
    def __init__(self) -> None:
        self.calls: List[Tuple[str, tuple]] = []
        self.next_result = DispatchResult.applied()

    def _record(self, name: str, *args) -> DispatchResult:
        self.calls.append((name, args))
        return self.next_result

    async def start_task(self, prompt, origin_peer_id):
        self.calls.append(("start_task", (prompt, origin_peer_id)))
        return DispatchResult.applied("started", {"task_id": "t-new"})

    async def follow_up(self, task, text): return self._record("follow_up", text)
    async def decide_approval(self, task, entry, approved, note): return self._record("decide_approval", entry.item_id, approved, note)
    async def answer_clarification(self, task, entry, text): return self._record("answer_clarification", text)
    async def answer_command_input(self, task, entry, action, value): return self._record("answer_command_input", action, value)
    async def answer_provider_interaction(self, task, entry, outcome, values): return self._record("provider", outcome, values)
    async def submit_checklist_decisions(self, task, decisions): return self._record("checklist", [(e.item_id, c, t) for e, c, t in decisions])
    async def send_note(self, task, text): return self._record("send_note", text)
    async def run_control(self, task, action): return self._record("run_control", action)


class Rig:
    def __init__(self, tmp_path, policy: str = "all") -> None:
        self.backend = FakeBackend()
        self.transport = FakeTransport(self.backend)
        self.store = SubstrateStore(tmp_path / "substrate.sqlite3")
        self.store.ensure_schema()
        self.executor_key = make_peer("33333333-3333-4333-8333-333333333333", 3)
        self.phone = make_peer("22222222-2222-4222-8222-222222222222", 2)
        self.executor_id = self.executor_key.peer_id
        identity = PeerIdentity(self.executor_id, "Test Mac", "macos", ("executor",), self.executor_key.key.public_key_b64(), now_timestamp())
        self.store.insert_identity(identity)
        self.tasks = FakeTasks()
        self.dispatcher = FakeDispatcher()
        self.vault = FakeVault()
        self.keyring = ContentKeyring(self.vault)
        self.service = SubstrateService(
            store=self.store, transport=self.transport, identity=LoadedIdentity(identity, self.executor_key.key), tasks=self.tasks,
            dispatcher=self.dispatcher, keyring=self.keyring, default_policy=lambda: policy,
        )
        self.phone_keys = DictKeys(self.executor_key)
        self.phone_seen = MemorySeen()
        self.phone_content = ContentKeyring(FakeVault())
        self._sent = 0

    def trust_phone(self, policy: str = "all") -> TrustedPeer:
        from api.services.substrate.pairing import DEFAULT_CONTROLLER_COMMANDS

        peer = TrustedPeer(
            self.phone.peer_id, "Test phone", "ios", ("controller",), self.phone.key.public_key_b64(), DEFAULT_CONTROLLER_COMMANDS,
            policy, now_timestamp(),
        )
        self.store.upsert_trusted_peer(peer)
        return peer

    async def phone_put(self, doc_type: str, doc_id: str, path: str, body: Dict[str, Any], key: Optional[ContentKey] = None):
        document = build_document(
            doc_type=doc_type, doc_id=doc_id, writer_peer_id=self.phone.peer_id, revision=1, body=body, signing_key=self.phone.key,
            content_key=key,
        )
        await self.transport.put(path, document.data, expect_etag=None)

    async def phone_publish_card(self, agree: Optional[str] = None) -> None:
        await self.phone_put("peer_card", self.phone.peer_id, f"peers/{self.phone.peer_id}.json", {
            "peer_id": self.phone.peer_id, "display_name": "Test phone", "platform": "ios", "roles": ["controller"],
            "capabilities": {"os_version": "", "app_version": "1", "protocol_versions": [1], "tools": [], "local_models": [], "can_run_shell": False},
            "sign_public_key_b64": self.phone.key.public_key_b64(), "agree_public_key_b64": agree,
        })

    async def send(self, command_type: str, *, task_id: Optional[str] = "t1", args=None, item_id=None, hash_=None, expires_in=3600,
                   issued_ago=60, key: Optional[ContentKey] = None) -> str:
        cmd_id = str(uuid.uuid4())
        self._sent += 1
        now = datetime.now(timezone.utc) + timedelta(milliseconds=self._sent)  # strictly increasing, as a real phone's commands are
        body = {
            "cmd_id": cmd_id, "type": command_type, "executor_peer_id": self.executor_id, "issuer_peer_id": self.phone.peer_id,
            "task_id": task_id, "issued_at": format_timestamp(now - timedelta(seconds=issued_ago)),
            "expires_at": format_timestamp(now + timedelta(seconds=expires_in)), "args": args if args is not None else {},
            "binds": {"item_id": item_id, "action_hash": hash_, "state_revision": None},
        }
        await self.phone_put("command", cmd_id, f"inbox/{self.executor_id}/{self.phone.peer_id}/{cmd_id}.json", body, key)
        return cmd_id

    async def receipt(self, cmd_id: str, key: Optional[ContentKey] = None) -> Optional[dict]:
        path = f"receipts/{self.executor_id}/{cmd_id}.json"
        fetched = await self.transport.get(path)
        if fetched is None:
            return None
        contents = self.phone_content
        outcome = read_document(path, fetched.data, keys=self.phone_keys, content_keys=contents)
        assert outcome.document is not None, outcome.reason
        return outcome.document.body

    async def read(self, path: str) -> dict:
        fetched = await self.transport.get(path)
        assert fetched is not None, path
        outcome = read_document(path, fetched.data, keys=self.phone_keys, seen=self.phone_seen, content_keys=self.phone_content)
        assert outcome.document is not None, outcome.reason
        return outcome.document.body


@pytest.fixture
def rig(tmp_path):
    return Rig(tmp_path)


@pytest.mark.asyncio
async def test_pass_publishes_manifest_card_index_and_a_redacted_state(rig):
    rig.tasks.snapshots["t1"] = snapshot([waiting_approval()], turns=3)
    await rig.service.run_once()
    assert (await rig.read("manifest.json"))["created_by_peer_id"] == rig.executor_id
    assert (await rig.read(f"peers/{rig.executor_id}.json"))["roles"] == ["executor"]
    index = await rig.read(f"index/{rig.executor_id}.json")
    assert index["tasks"][0]["task_id"] == "t1" and index["tasks"][0]["waiting_count"] == 1
    state = await rig.read("tasks/t1/state.json")
    assert SECRET not in json.dumps(state), "free text is redacted before publishing"
    assert state["waiting"][0]["action_hash"] == action_hash(waiting_approval().action)
    assert state["controls"]["can_answer"] is True and state["turns"]["total"] == 3 and state["turns"]["older_pages"] == 0
    revision_before = (await rig.transport.get("tasks/t1/state.json")).etag
    await rig.service.run_once()
    assert (await rig.transport.get("tasks/t1/state.json")).etag == revision_before, "an unchanged state is not rewritten"


@pytest.mark.asyncio
async def test_sensitive_prompt_is_listed_but_cannot_be_answered(rig):
    entry = WaitingEntry("req-1", "command_input", "Password:", "sudo", "unknown", {"request_id": "req-1", "sensitive": True}, 1,
                         now_timestamp(), sensitive=True)
    rig.tasks.snapshots["t1"] = snapshot([entry])
    await rig.service.run_once()
    item = (await rig.read("tasks/t1/state.json"))["waiting"][0]
    assert item["action_hash"] == "" and "desktop" in item["summary"] and item["detail"] == ""
    assert (await rig.read("tasks/t1/state.json"))["controls"]["can_answer"] is False
    rig.trust_phone()
    cmd = await rig.send("answer_command_input", item_id="req-1", hash_=action_hash(entry.action), args={"action": "answer", "value": "x"})
    await rig.service.run_once()
    receipt = await rig.receipt(cmd)
    assert receipt["reason_code"] == "policy_denied" and rig.dispatcher.calls == []


@pytest.mark.asyncio
async def test_long_chains_split_into_immutable_pages_with_no_gap(rig):
    rig.tasks.snapshots["t1"] = snapshot(turns=75)
    await rig.service.run_once()
    state = await rig.read("tasks/t1/state.json")
    pages = state["turns"]["older_pages"]
    recent = state["turns"]["recent"]
    assert pages == 5 and len(recent) == 25 and state["turns"]["total"] == 75
    covered = [turn["turn_id"] for number in range(1, pages + 1) for turn in (await rig.read(f"tasks/t1/turns/{number:04d}.json"))["turns"]]
    assert covered + [turn["turn_id"] for turn in recent] == [f"turn-{i}" for i in range(75)]


@pytest.mark.asyncio
async def test_approve_is_applied_once_and_replay_is_ignored(rig):
    entry = waiting_approval()
    rig.tasks.snapshots["t1"] = snapshot([entry])
    rig.trust_phone()
    cmd = await rig.send("approve", item_id="appr-1", hash_=action_hash(entry.action), args={"remember": False, "note": "ok"})
    await rig.service.run_once()
    assert rig.dispatcher.calls == [("decide_approval", ("appr-1", True, "ok"))]
    receipt = await rig.receipt(cmd)
    assert receipt["status"] == "applied" and receipt["reason_code"] is None
    await rig.service.run_once()
    assert len(rig.dispatcher.calls) == 1
    assert rig.store.ledger_get(cmd).status == "applied" and rig.store.ledger_get(cmd).receipt_published_at is not None


@pytest.mark.asyncio
async def test_authorization_failures_have_exact_reason_codes(rig):
    entry = waiting_approval()
    rig.tasks.snapshots["t1"] = snapshot([entry])
    rig.trust_phone()
    good_hash = action_hash(entry.action)
    cases = {
        "mismatch": await rig.send("approve", item_id="appr-1", hash_="0" * 64, args={"remember": False}),
        "no_item": await rig.send("approve", item_id="nope", hash_=good_hash, args={"remember": False}),
        "remember": await rig.send("approve", item_id="appr-1", hash_=good_hash, args={"remember": True}),
        "task": await rig.send("approve", task_id="missing", item_id="appr-1", hash_=good_hash, args={"remember": False}),
        "expired": await rig.send("send_note", args={"text": "hi"}, expires_in=-60, issued_ago=3600),
        "long_note": await rig.send("send_note", args={"text": "x" * 8001}),
        "pair_when_trusted": await rig.send("pair", task_id=None, args={"nonce": "n" * 22, "proof": "AA=="}),
    }
    await rig.service.run_once()
    expected = {
        "mismatch": "action_hash_mismatch", "no_item": "item_not_found", "remember": "policy_denied", "task": "task_not_found",
        "expired": "expired", "long_note": "invalid_args", "pair_when_trusted": "command_not_allowed",
    }
    for name, cmd in cases.items():
        assert (await rig.receipt(cmd))["reason_code"] == expected[name], name
    assert rig.dispatcher.calls == []


@pytest.mark.asyncio
async def test_approval_policy_low_medium_only_blocks_high_risk_but_not_deny(tmp_path):
    rig = Rig(tmp_path)
    entry = waiting_approval("high")
    rig.tasks.snapshots["t1"] = snapshot([entry])
    rig.trust_phone(policy="low_medium_only")
    h = action_hash(entry.action)
    approve = await rig.send("approve", item_id="appr-1", hash_=h, args={"remember": False})
    deny = await rig.send("deny", item_id="appr-1", hash_=h, args={"remember": False})
    await rig.service.run_once()
    assert (await rig.receipt(approve))["reason_code"] == "policy_denied"
    assert (await rig.receipt(deny))["status"] == "applied"
    assert rig.dispatcher.calls == [("decide_approval", ("appr-1", False, ""))]


@pytest.mark.asyncio
async def test_choices_forms_and_checklists_are_validated_against_the_executors_record(rig):
    field = {"name": "plan", "label": "Plan", "required": True, "kind": "choice", "choices": ["a", "b"]}
    provider = WaitingEntry("pi-1", "provider_interaction", "Pick", "", "low", {"interaction_id": "pi-1", "fields": [field]}, 1,
                            now_timestamp(), fields=(field,))
    decision = WaitingEntry("ck-1", "checklist_decision", "Choose", "", "low", {"item_id": "ck-1", "options": [["x", "X"]]}, 1,
                            now_timestamp(), options=(("x", "X"), ("y", "Y")))
    rig.tasks.snapshots["t1"] = snapshot([provider, decision])
    rig.trust_phone()
    await rig.service.run_once()
    state = await rig.read("tasks/t1/state.json")
    kinds = {item["kind"]: item for item in state["waiting"]}
    assert kinds["checklist_decision"]["options"] == [{"value": "x", "label": "X"}, {"value": "y", "label": "Y"}]
    assert kinds["provider_interaction"]["fields"][0]["choices"] == ["a", "b"]
    ph, dh = action_hash(provider.action), action_hash(decision.action)
    bad_choice = await rig.send("answer_provider_interaction", item_id="pi-1", hash_=ph, args={"outcome": "accept", "values": {"plan": "z"}})
    missing = await rig.send("answer_provider_interaction", item_id="pi-1", hash_=ph, args={"outcome": "accept", "values": {}})
    ok = await rig.send("answer_provider_interaction", item_id="pi-1", hash_=ph, args={"outcome": "accept", "values": {"plan": "b"}})
    bad_decision = await rig.send("submit_checklist_decisions", args={"decisions": [{"item_id": "ck-1", "choice": "q", "text": "", "action_hash": dh}]})
    good_decision = await rig.send("submit_checklist_decisions", args={"decisions": [{"item_id": "ck-1", "choice": "y", "text": "why", "action_hash": dh}]})
    await rig.service.run_once()
    assert [(await rig.receipt(c))["reason_code"] for c in (bad_choice, missing, bad_decision)] == ["invalid_args"] * 3
    assert (await rig.receipt(ok))["status"] == "applied" and (await rig.receipt(good_decision))["status"] == "applied"
    assert rig.dispatcher.calls == [("provider", ("accept", {"plan": "b"})), ("checklist", ([("ck-1", "y", "why")],))]


@pytest.mark.asyncio
async def test_start_task_records_the_origin_device_and_run_control_respects_flags(rig):
    rig.tasks.snapshots["t1"] = snapshot()
    rig.trust_phone()
    start = await rig.send("start_task", task_id=None, args={"prompt": "Do a thing"})
    pause = await rig.send("pause")
    resume = await rig.send("resume")
    await rig.service.run_once()
    assert (await rig.receipt(start))["result"] == {"task_id": "t-new"}
    origin = rig.store.get_task_origin("t-new")
    assert origin.origin_peer_id == rig.phone.peer_id and origin.origin_platform == "ios"
    assert (await rig.receipt(pause))["status"] == "applied"
    assert (await rig.receipt(resume))["reason_code"] == "invalid_args", "can_resume is false in this snapshot"


@pytest.mark.asyncio
async def test_unknown_and_revoked_issuers(rig):
    rig.tasks.snapshots["t1"] = snapshot()
    stranger = await rig.send("send_note", args={"text": "hi"})
    await rig.service.run_once()
    assert rig.store.ledger_get(stranger) is None and await rig.receipt(stranger) is None
    rig.trust_phone()
    rig.store.revoke_peer(rig.phone.peer_id)
    after = await rig.send("send_note", args={"text": "hi"})
    await rig.service.run_once()
    assert (await rig.receipt(after))["reason_code"] == "revoked_peer"


@pytest.mark.asyncio
async def test_bad_signature_flood_mutes_the_issuer(rig):
    rig.trust_phone()
    impostor = make_peer(rig.phone.peer_id, 9)
    for _ in range(7):
        cmd_id = str(uuid.uuid4())
        body = {
            "cmd_id": cmd_id, "type": "send_note", "executor_peer_id": rig.executor_id, "issuer_peer_id": rig.phone.peer_id, "task_id": "t1",
            "issued_at": now_timestamp(), "expires_at": format_timestamp(datetime.now(timezone.utc) + timedelta(hours=1)),
            "args": {"text": "x"}, "binds": {"item_id": None, "action_hash": None, "state_revision": None},
        }
        document = build_document(doc_type="command", doc_id=cmd_id, writer_peer_id=rig.phone.peer_id, revision=1, body=body, signing_key=impostor.key)
        await rig.transport.put(f"inbox/{rig.executor_id}/{rig.phone.peer_id}/{cmd_id}.json", document.data, expect_etag=None)
    await rig.service.run_once()
    assert any("bad signatures" in message for message in rig.service.executor.diagnostics)
    assert rig.store.list_audit()[0]["event"] == "issuer_muted"


@pytest.mark.asyncio
async def test_startup_reconcile_never_redispatches(rig):
    rig.trust_phone()
    stuck = str(uuid.uuid4())
    rig.store.ledger_begin(stuck, rig.phone.peer_id, "t1", "approve")
    rig.store.ledger_set_status(stuck, "applying")
    assert await rig.service.executor.reconcile_startup() == 1
    row = rig.store.ledger_get(stuck)
    assert (row.status, row.reason) == ("rejected", "internal_error") and rig.dispatcher.calls == []


@pytest.mark.asyncio
async def test_receipt_publish_failure_is_retried_without_reapplying(rig):
    from api.services.substrate.transport.base import TransientTransportError

    entry = waiting_approval()
    rig.tasks.snapshots["t1"] = snapshot([entry])
    rig.trust_phone()
    await rig.service.run_once()
    cmd = await rig.send("send_note", args={"text": "hello"})
    original_put = rig.transport.put
    calls = {"n": 0}

    async def flaky_put(path, data, *, expect_etag):
        if path.startswith("receipts/") and calls["n"] < 2:
            calls["n"] += 1
            raise TransientTransportError("offline")
        return await original_put(path, data, expect_etag=expect_etag)

    rig.transport.put = flaky_put
    await rig.service.run_once()
    assert await rig.receipt(cmd) is None and rig.store.ledger_get(cmd).status == "applied"
    await rig.service.run_once()
    assert (await rig.receipt(cmd))["status"] == "applied"
    assert [call[0] for call in rig.dispatcher.calls] == ["send_note"]


@pytest.mark.asyncio
async def test_confirm_pairing_end_to_end_then_commands_work_and_the_offer_is_withdrawn(rig):
    rig.tasks.snapshots["t1"] = snapshot()
    status = await rig.service.start_pairing("confirm")
    code = status["pairing"]["code"]
    await rig.service.run_once()
    offer = await rig.read(f"offers/{rig.executor_id}.json")
    assert code not in json.dumps(offer) and offer["trust_level"] == "confirm"
    await rig.phone_publish_card()
    nonce = offer["nonce"]
    pair = await rig.send("pair", task_id=None, args={
        "nonce": nonce, "proof": b64encode(rig.phone.key.sign(proof_message(nonce, rig.executor_id))),
        "code_mac": compute_code_mac(code, rig.phone.key.public_key_b64(), rig.executor_key.key.public_key_b64(), nonce),
        "agree_public_key_b64": None,
    })
    await rig.service.run_once()
    assert await rig.receipt(pair) is None, "no receipt until the desktop user decides"
    pending = rig.service.status()["pending_confirmations"]
    assert len(pending) == 1 and pending[0]["display_name"] == "Test phone"
    assert await rig.service.executor.confirm_pairing(pending[0]["request_id"]) is True
    assert (await rig.receipt(pair))["status"] == "applied"
    assert rig.store.get_trusted_peer(rig.phone.peer_id) is not None
    await rig.service.run_once()
    assert await rig.transport.get(f"offers/{rig.executor_id}.json") is None, "a consumed session withdraws its offer"
    note = await rig.send("send_note", args={"text": "hello"})
    await rig.service.run_once()
    assert (await rig.receipt(note))["status"] == "applied"
    assert [row["event"] for row in rig.store.list_audit()][:2] == ["peer_enrolled", "pairing_awaiting_confirmation"]


@pytest.mark.asyncio
async def test_desktop_decline_and_wrong_code_leave_no_trust(rig):
    await rig.service.start_pairing("confirm")
    await rig.service.run_once()
    offer = await rig.read(f"offers/{rig.executor_id}.json")
    await rig.phone_publish_card()
    nonce = offer["nonce"]
    wrong = await rig.send("pair", task_id=None, args={
        "nonce": nonce, "proof": b64encode(rig.phone.key.sign(proof_message(nonce, rig.executor_id))),
        "code_mac": compute_code_mac("000000" if rig.service.pairing.active_session().code != "000000" else "111111",
                                     rig.phone.key.public_key_b64(), rig.executor_key.key.public_key_b64(), nonce),
        "agree_public_key_b64": None,
    })
    await rig.service.run_once()
    assert (await rig.receipt(wrong))["reason_code"] == "policy_denied"
    assert rig.store.get_trusted_peer(rig.phone.peer_id) is None


@pytest.mark.asyncio
async def test_folder_access_mode_enrolls_without_confirmation(rig):
    await rig.service.start_pairing("folder_access")
    await rig.service.run_once()
    offer = await rig.read(f"offers/{rig.executor_id}.json")
    assert offer["trust_level"] == "folder_access"
    await rig.phone_publish_card()
    nonce = offer["nonce"]
    pair = await rig.send("pair", task_id=None, args={
        "nonce": nonce, "proof": b64encode(rig.phone.key.sign(proof_message(nonce, rig.executor_id))), "code_mac": None,
        "agree_public_key_b64": None,
    })
    await rig.service.run_once()
    assert (await rig.receipt(pair))["status"] == "applied" and rig.store.get_trusted_peer(rig.phone.peer_id) is not None
    assert rig.store.list_audit()[0]["event"] == "peer_auto_enrolled"


@pytest.mark.asyncio
async def test_encrypted_mode_grants_keys_encrypts_documents_and_rotates_on_revoke(rig):
    agree_private, agree_public = generate_agreement_key()
    rig.tasks.snapshots["t1"] = snapshot()
    await rig.service.enable_encryption()
    await rig.service.start_pairing("folder_access")
    await rig.service.run_once()
    offer = await rig.read(f"offers/{rig.executor_id}.json")
    await rig.phone_publish_card(agree_public)
    nonce = offer["nonce"]
    pair = await rig.send("pair", task_id=None, args={
        "nonce": nonce, "proof": b64encode(rig.phone.key.sign(proof_message(nonce, rig.executor_id))), "code_mac": None,
        "agree_public_key_b64": agree_public,
    })
    await rig.service.run_once()
    assert (await rig.receipt(pair))["status"] == "applied"
    grant = await rig.read(f"keys/{rig.executor_id}/{rig.phone.peer_id}.json")
    key = open_key_grant_body(grant, agree_private)
    assert key == rig.keyring.current()
    raw = json.loads((await rig.transport.get("tasks/t1/state.json")).data)
    assert raw["body"] is None and raw["enc"]["kid"] == key.key_id, "state is encrypted"
    await rig.phone_content.adopt(key)
    assert (await rig.read("tasks/t1/state.json"))["task"]["title"] == "Tidy files"
    encrypted_note = await rig.send("send_note", args={"text": "secret"}, key=key)
    await rig.service.run_once()
    assert (await rig.receipt(encrypted_note))["status"] == "applied"
    await rig.service.revoke_peer(rig.phone.peer_id)
    assert await rig.transport.get(f"keys/{rig.executor_id}/{rig.phone.peer_id}.json") is None
    assert rig.keyring.current().key_id != key.key_id, "revoking rotates the content key"
    await rig.service.run_once()
    raw = json.loads((await rig.transport.get("tasks/t1/state.json")).data)
    assert raw["enc"]["kid"] == rig.keyring.current().key_id, "state is re-encrypted under the new key"


@pytest.mark.asyncio
async def test_a_lost_local_record_is_repaired_from_the_file(rig):
    rig.tasks.snapshots["t1"] = snapshot()
    await rig.service.run_once()
    import sqlite3

    with sqlite3.connect(rig.store.path) as connection:
        connection.execute("DELETE FROM substrate_published_docs")
    rig.tasks.snapshots["t1"] = snapshot(turns=2)
    rig.service.mark_dirty("t1")
    await rig.service.run_once()
    state = await rig.read("tasks/t1/state.json")
    assert state["turns"]["total"] == 2


@pytest.mark.asyncio
async def test_a_foreign_writer_at_our_path_is_an_ownership_conflict(rig):
    from api.services.substrate.publisher import OwnershipConflict

    rig.tasks.snapshots["t1"] = snapshot()
    stranger = make_peer("44444444-4444-4444-8444-444444444444", 4)
    document = build_document(
        doc_type="heartbeat", doc_id=rig.executor_id, writer_peer_id=rig.executor_id, revision=1,
        body={"peer_id": rig.executor_id, "alive_at": now_timestamp(), "app_version": ""}, signing_key=stranger.key,
    )
    await rig.transport.put(f"heartbeats/{rig.executor_id}.json", document.data, expect_etag=None)
    with pytest.raises(OwnershipConflict):
        await rig.service.run_once()


@pytest.mark.asyncio
async def test_one_issuers_commands_apply_in_the_order_it_issued_them(rig):
    rig.tasks.snapshots["t1"] = snapshot()
    rig.trust_phone()
    ids = [await rig.send("pause"), await rig.send("cancel"), await rig.send("pause"), await rig.send("cancel")]
    ids.reverse()  # the listing order of the transport must not matter
    await rig.service.run_once()
    assert rig.dispatcher.calls == [("run_control", ("pause",)), ("run_control", ("cancel",)), ("run_control", ("pause",)), ("run_control", ("cancel",))]
    for cmd_id in ids:
        assert (await rig.receipt(cmd_id))["status"] == "applied"
