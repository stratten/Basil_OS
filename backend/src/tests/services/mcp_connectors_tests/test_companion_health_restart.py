"""A background program that keeps running but never becomes usable is restarted, and one that reports a state only the person can fix is left alone."""

from __future__ import annotations

import asyncio
import contextlib
import json
import sys
from pathlib import Path
from typing import Any, AsyncIterator, Callable, Dict

import pytest

from api.core.models.preferences import Preferences
from api.core.preferences import preferences_io
from api.services.mcp_connectors.companion_supervisor import CompanionSupervisor, set_companion_supervisor
from api.services.mcp_connectors.local_server_registration import register_local_server_record

FIXTURE = str(Path(__file__).with_name("stdio_fixture_server.py"))

FAKE_BRIDGE = """
import http.server, json, os, socketserver, sys
port, state_file, token = int(sys.argv[1]), sys.argv[2], os.environ["BRIDGE_TOKEN"]
class Server(http.server.ThreadingHTTPServer):
    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_port = self.server_address[1]
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        if self.headers.get("Authorization") != "Bearer " + token:
            self.send_response(401); self.end_headers(); return
        body = open(state_file, "rb").read()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(body)
print("the token is " + token, flush=True)
Server(("127.0.0.1", port), Handler).serve_forever()
"""

PROBE: Dict[str, Any] = {
    "url": "http://127.0.0.1:{port}/api/connection",
    "auth": "bearer_run_secret",
    "state_path": "state",
    "states": {"connected": "ready", "pairing": "needs_action", "connecting": "starting", "disconnected": "starting", "error": "failed"},
    "message_path": "message",
}


async def _fast_sleep(_seconds: float) -> None:
    await asyncio.sleep(0.03)


async def _eventually(predicate: Callable[[], bool], timeout: float = 15.0) -> None:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline:
        if predicate():
            return
        await asyncio.sleep(0.03)
    raise AssertionError("the condition never became true")


@pytest.fixture
def stored_preferences(monkeypatch) -> Dict[str, Preferences]:
    holder = {"value": Preferences()}
    monkeypatch.setattr(preferences_io, "load_preferences", lambda: holder["value"].model_copy(deep=True))
    monkeypatch.setattr(preferences_io, "save_preferences", lambda prefs: holder.__setitem__("value", prefs.model_copy(deep=True)))
    return holder


@contextlib.asynccontextmanager
async def _bridge(tmp_path: Path, state: str, backoff: tuple = (0.02, 0.02, 0.02), restart_after: float = 0.3) -> AsyncIterator[Any]:
    tmp_path.mkdir(parents=True, exist_ok=True)
    state_file = tmp_path / "state.json"
    state_file.write_text(json.dumps({"state": state, "message": f"The bridge is {state}."}))
    supervisor = CompanionSupervisor(
        tmp_path / "local_servers",
        ready_timeout_seconds=15.0,
        stop_grace_seconds=3.0,
        backoff_seconds=backoff,
        probe_sleep=_fast_sleep,
        unhealthy_restart_seconds=restart_after,
        health_check_seconds=0.03,
    )
    set_companion_supervisor(supervisor)
    record = register_local_server_record(
        friendly_name="Fake bridge",
        command=sys.executable,
        args=[FIXTURE],
        env={"ADAPTER_TOKEN": "{run_secret}"},
        companion={
            "command": sys.executable,
            "args": ["-c", FAKE_BRIDGE, "{port}", str(state_file)],
            "env": {"BRIDGE_TOKEN": "{run_secret}"},
            "probe": PROBE,
        },
    )
    try:
        yield supervisor, record, state_file
    finally:
        await supervisor.stop_all()
        set_companion_supervisor(None)


@pytest.mark.asyncio
async def test_a_program_stuck_starting_is_restarted_with_a_new_run(tmp_path, stored_preferences):
    async with _bridge(tmp_path, "disconnected") as (supervisor, record, state_file):
        await supervisor.start(record.id)
        first = supervisor.run_secret_for(record.id)

        await _eventually(lambda: supervisor.snapshot(record.id).restart_count >= 1)
        await _eventually(lambda: supervisor.run_secret_for(record.id) not in (None, first))

        assert supervisor.snapshot(record.id).restart_count >= 1


@pytest.mark.asyncio
async def test_a_stuck_program_that_comes_back_is_not_restarted_again(tmp_path, stored_preferences):
    async with _bridge(tmp_path, "disconnected", restart_after=0.6) as (supervisor, record, state_file):
        await supervisor.start(record.id)
        state_file.write_text(json.dumps({"state": "connected", "message": "Connected."}))
        await _eventually(lambda: (supervisor.snapshot(record.id).health is not None and supervisor.snapshot(record.id).health.phase == "ready"))
        await asyncio.sleep(1.0)

        assert supervisor.snapshot(record.id).restart_count == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["error", "pairing"])
async def test_a_state_the_program_reports_about_itself_is_never_restarted(tmp_path, stored_preferences, state):
    async with _bridge(tmp_path, state) as (supervisor, record, state_file):
        await supervisor.start(record.id)
        await asyncio.sleep(1.0)

        snapshot = supervisor.snapshot(record.id)
        assert snapshot.status == "running" and snapshot.restart_count == 0


@pytest.mark.asyncio
async def test_a_status_page_that_cannot_be_read_counts_as_unusable(tmp_path, stored_preferences):
    async with _bridge(tmp_path, "connected") as (supervisor, record, state_file):
        await supervisor.start(record.id)
        await _eventually(lambda: (supervisor.snapshot(record.id).health is not None and supervisor.snapshot(record.id).health.phase == "ready"))
        state_file.write_text("this is not json")

        await _eventually(lambda: supervisor.snapshot(record.id).restart_count >= 1)


@pytest.mark.asyncio
async def test_a_program_that_never_recovers_is_given_up_on_after_the_restart_budget(tmp_path, stored_preferences):
    async with _bridge(tmp_path, "disconnected", backoff=(0.02, 0.02), restart_after=0.2) as (supervisor, record, state_file):
        await supervisor.start(record.id)

        await _eventually(lambda: supervisor.snapshot(record.id).status == "failed", timeout=30.0)
        snapshot = supervisor.snapshot(record.id)

        assert snapshot.restart_count == 2
        assert "gave up" in (snapshot.last_error or "")
        await asyncio.sleep(0.5)
        assert supervisor.snapshot(record.id).restart_count == 2


@pytest.mark.asyncio
async def test_stopping_the_program_ends_the_health_watch(tmp_path, stored_preferences):
    async with _bridge(tmp_path, "disconnected", restart_after=0.3) as (supervisor, record, state_file):
        await supervisor.start(record.id)
        await supervisor.stop(record.id)
        await asyncio.sleep(0.8)

        snapshot = supervisor.snapshot(record.id)
        assert snapshot.status == "stopped" and snapshot.restart_count == 0


@pytest.mark.asyncio
async def test_restart_replaces_a_running_program_with_a_fresh_run(tmp_path, stored_preferences):
    async with _bridge(tmp_path, "connected", restart_after=60.0) as (supervisor, record, state_file):
        await supervisor.start(record.id)
        first = supervisor.run_secret_for(record.id)

        snapshot = await supervisor.restart(record.id)

        assert snapshot.status == "running"
        assert supervisor.run_secret_for(record.id) not in (None, first)
