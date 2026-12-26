"""The loopback adapter maps Basil's routes to the substrate ports. Routes are stubbed with httpx.MockTransport; the live check is separate."""

import json
from typing import Any, Callable, Dict, List, Tuple

import httpx
import pytest

from api.services.substrate.loopback_adapter import BackendTaskSource, LoopbackClient, LoopbackDispatcher
from api.services.substrate.ports import TaskSnapshot, WaitingEntry
from api.services.substrate.projection import action_hash, task_state_body
from api.services.substrate.schemas import validate_body


class Stub:
    def __init__(self) -> None:
        self.routes: Dict[Tuple[str, str], Callable[[dict], Tuple[int, Any]]] = {}
        self.calls: List[Tuple[str, str, Any]] = []

    def on(self, method: str, path: str, response: Any, status: int = 200):
        self.routes[(method, path)] = lambda body: (status, response)

    def client(self) -> LoopbackClient:
        async def factory():
            def handler(request: httpx.Request) -> httpx.Response:
                path = request.url.path.removeprefix("/api/v1/agent-tasks")
                body = json.loads(request.content) if request.content else None
                self.calls.append((request.method, path, body))
                route = self.routes.get((request.method, path))
                if route is None:
                    return httpx.Response(404, json={"detail": "no route"})
                status, payload = route(body)
                return httpx.Response(status, json=payload)

            return httpx.AsyncClient(transport=httpx.MockTransport(handler), base_url="http://test")

        return LoopbackClient(factory)


DETAIL = {
    "id": "root-1", "title": "Tidy", "original_prompt": "Tidy my files", "timestamp": "2026-12-26T10:00:00Z", "status": "awaiting_user_input",
    "result_message": None, "follow_ups": [{"id": "turn-2", "original_prompt": "and then", "timestamp": "2026-12-26T10:05:00.123456+00:00",
                                              "status": "processing", "result_message": "working"}], "files": [],
    "checkpoint_data": None,
}


def populated_stub() -> Stub:
    stub = Stub()
    stub.on("GET", "/root-1", DETAIL)
    stub.on("GET", "/turn-2/execution-approvals/pending", {"approvals": [{
        "approval_id": "ap-1", "agent_task_id": "turn-2", "command": "rm -rf build", "reason": "Delete the build", "risk_level": "high",
        "generalized_pattern": "rm *", "revision": 4, "context": {"cwd": "/tmp/p"}}], "orphaned_approval_ids": []})
    stub.on("GET", "/turn-2/command-input/pending", {"requests": [
        {"request_id": "ci-1", "prompt": "Password:", "secret": True, "command": "sudo x", "created_at": "2026-12-26T10:06:00Z"}]})
    stub.on("GET", "/turn-2/provider-interactions/pending", {"interaction": {"id": "pi-1", "message": "Pick a plan", "fields": [
        {"name": "plan", "label": "Plan", "required": True, "choices": ["a", "b"]}]}})
    stub.on("GET", "/root-1/checklist", {"items": [
        {"id": "it-1", "title": "Choose", "status": "waiting_user", "proposal": {"prompt": "Proceed?", "input_type": "yes_no", "revision": 2, "options": []}, "decision": None},
        {"id": "it-2", "title": "Done thing", "status": "done"}]})
    return stub


@pytest.mark.asyncio
async def test_snapshot_maps_routes_to_protocol_ready_entries():
    stub = populated_stub()
    snapshot = await BackendTaskSource(stub.client()).snapshot("root-1")
    assert snapshot.status == "processing" and snapshot.current_turn_id == "turn-2"
    assert snapshot.updated_at == "2026-12-26T10:05:00.123Z"
    kinds = {entry.kind: entry for entry in snapshot.waiting}
    assert set(kinds) == {"approval", "command_input", "provider_interaction", "checklist_decision"}
    assert kinds["approval"].action == {"approval_id": "ap-1", "command": "rm -rf build", "risk_level": "high", "task_id": "turn-2", "working_directory": "/tmp/p"}
    assert kinds["command_input"].sensitive is True
    assert kinds["provider_interaction"].fields[0]["kind"] == "choice"
    assert kinds["checklist_decision"].options == (("Yes", "Yes"), ("No", "No")) and kinds["checklist_decision"].expected_revision == 2
    assert snapshot.can_pause and snapshot.can_cancel and not snapshot.can_resume
    validate_body("task_state", task_state_body(snapshot, "33333333-3333-4333-8333-333333333333", "33333333-3333-4333-8333-333333333333"))


@pytest.mark.asyncio
async def test_missing_task_and_backend_errors_do_not_raise():
    stub = Stub()
    assert await BackendTaskSource(stub.client()).snapshot("nope") is None


@pytest.mark.asyncio
async def test_approval_dispatch_uses_the_executors_own_command_and_revision():
    stub = populated_stub()
    stub.on("POST", "/approval/decide", {"success": True})
    source = BackendTaskSource(stub.client())
    snapshot = await source.snapshot("root-1")
    entry = next(e for e in snapshot.waiting if e.kind == "approval")
    result = await LoopbackDispatcher(stub.client()).decide_approval(snapshot, entry, True, "go")
    assert result.status == "applied"
    method, path, body = stub.calls[-1]
    assert (method, path) == ("POST", "/approval/decide")
    assert body == {"approval_id": "ap-1", "command": "rm -rf build", "approved": True, "remember_choice": False, "pattern_type": "exact",
                    "agent_task_id": "turn-2", "expected_revision": 4, "user_note": "go"}


@pytest.mark.asyncio
async def test_http_errors_map_to_reason_codes():
    stub = populated_stub()
    snapshot = await BackendTaskSource(stub.client()).snapshot("root-1")
    entry = next(e for e in snapshot.waiting if e.kind == "approval")
    dispatcher = LoopbackDispatcher(stub.client())
    cases = {409: "item_already_resolved", 404: "item_not_found", 422: "invalid_args", 500: "internal_error"}
    for status, expected in cases.items():
        stub.on("POST", "/approval/decide", {"detail": "nope"}, status=status)
        assert (await dispatcher.decide_approval(snapshot, entry, True, "")).reason_code == expected
    stub.on("POST", "/approval/decide", {"detail": "The revision is stale"}, status=409)
    assert (await dispatcher.decide_approval(snapshot, entry, True, "")).reason_code == "stale_revision"


@pytest.mark.asyncio
async def test_checklist_flow_is_three_steps_and_reverts_when_delivery_fails():
    stub = populated_stub()
    stub.on("PUT", "/root-1/checklist/items/it-1/decision", {"item": {}})
    stub.on("POST", "/root-1/checklist/decisions/submit", {"messages": ["The user answered"], "skipped": [], "limit_chars": 9000})
    stub.on("POST", "/sessions/turn-2/message", {"success": True, "status": "queued"})
    stub.on("POST", "/root-1/checklist/decisions/revert", {"reverted": ["it-1"], "skipped": []})
    snapshot = await BackendTaskSource(stub.client()).snapshot("root-1")
    entry = next(e for e in snapshot.waiting if e.kind == "checklist_decision")
    dispatcher = LoopbackDispatcher(stub.client())
    good = await dispatcher.submit_checklist_decisions(snapshot, [(entry, "Yes", "because")])
    assert good.status == "applied"
    steps = [(m, p) for m, p, _ in stub.calls if p.startswith(("/root-1/checklist/items", "/root-1/checklist/decisions", "/sessions"))]
    assert [p.rsplit("/", 1)[-1] for m, p in steps] == ["decision", "submit", "message"]
    staged = next(body for m, p, body in stub.calls if m == "PUT")
    assert staged == {"proposal_revision": 2, "answer": {"text": "because", "selected": ["Yes"]}}
    stub.calls.clear()
    stub.on("POST", "/sessions/turn-2/message", {"detail": "not taking notes"}, status=409)
    bad = await dispatcher.submit_checklist_decisions(snapshot, [(entry, "No", "")])
    assert bad.status == "rejected"
    assert ("POST", "/root-1/checklist/decisions/revert") in [(m, p) for m, p, _ in stub.calls]


@pytest.mark.asyncio
async def test_run_control_and_note_target_the_current_turn():
    stub = populated_stub()
    for path in ("/sessions/turn-2/pause", "/sessions/turn-2/cancel", "/sessions/turn-2/message"):
        stub.on("POST", path, {"success": True, "status": "ok"})
    snapshot = await BackendTaskSource(stub.client()).snapshot("root-1")
    dispatcher = LoopbackDispatcher(stub.client())
    assert (await dispatcher.run_control(snapshot, "pause")).status == "applied"
    assert (await dispatcher.run_control(snapshot, "cancel")).status == "applied"
    assert (await dispatcher.send_note(snapshot, "hi")).status == "applied"
    stub.on("POST", "/sessions/turn-2/message", {"success": False, "status": "run_not_working"})
    assert (await dispatcher.send_note(snapshot, "hi")).reason_code == "task_terminal"


@pytest.mark.asyncio
async def test_start_task_returns_the_new_task_id():
    stub = Stub()
    stub.on("POST", "/process", {"success": True, "agent_task_id": "new-1"})
    result = await LoopbackDispatcher(stub.client()).start_task("Do it", "peer")
    assert result.status == "applied" and result.result == {"task_id": "new-1"}
    assert stub.calls[-1][2] == {"agent_task": "Do it"}


@pytest.mark.asyncio
async def test_loopback_reaches_the_real_app_through_its_request_guard():
    """The in-process client must pass BackendRequestGuardMiddleware and the webview-token check against the real FastAPI app."""
    import httpx
    from api.main import app
    from api.services.substrate.loopback_adapter import LoopbackClient

    client = LoopbackClient()
    try:
        status, payload = await client.call("GET", "/active")
        assert status == 200 and payload["count"] == 0 and payload["agents"] == []
        assert await BackendTaskSource(client).list_chain_ids() == []
    finally:
        await client.close()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=("127.0.0.1", 50505)), base_url="http://127.0.0.1") as bare:
        assert (await bare.get("/api/v1/agent-tasks/active")).status_code == 401
