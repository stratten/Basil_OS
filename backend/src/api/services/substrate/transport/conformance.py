"""Transport conformance suite (Companion 13). A transport may claim conditional_put only after the atomic group passes against the real provider.

The suite is plain async Python, not tied to pytest, so the same code runs against the fake, the local folder and (marked manual) real accounts.
Paths are layout-valid (tasks/<id>/...) so transports that filter by layout, such as the local folder, behave as they do in production.
"""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass, field
from typing import Awaitable, Callable, List, Optional

from .base import (
    PermanentTransportError,
    PreconditionFailed,
    SubstrateTransport,
    TransportError,
    TransportState,
)

TransportFactory = Callable[[], Awaitable[SubstrateTransport]]
MIN_ATOMIC_ROUNDS = 20
RACE_WIDTH = 16


class ConformanceFailure(AssertionError):
    """A transport behavior the protocol depends on does not hold."""


@dataclass
class ConformanceHooks:
    """Provider-specific ways to create the situations a transport must survive. Each receives the transport-relative path of a document."""

    inject_conflicted_copy: Optional[Callable[[str], Awaitable[None]]] = None
    inject_duplicate: Optional[Callable[[str], Awaitable[None]]] = None
    settle_s: float = 0.0  # pause after writes before a listing is asserted, for providers whose listings lag their writes
    visibility_timeout_s: float = 0.5  # how long another client may take to see a write; real providers need seconds


@dataclass
class ConformanceReport:
    passed: List[str] = field(default_factory=list)
    skipped: List[str] = field(default_factory=list)
    atomic_group_passed: bool = False
    atomic_rounds: int = 0

    @property
    def earns_conditional_put(self) -> bool:
        """True only when every atomic test passed with enough repetitions. Nothing else may set conditional_put=True."""
        return self.atomic_group_passed and self.atomic_rounds >= MIN_ATOMIC_ROUNDS


def _expect(condition: bool, message: str) -> None:
    if not condition:
        raise ConformanceFailure(message)


async def _expect_raises(exception_type: type, awaitable: Awaitable, message: str) -> BaseException:
    try:
        await awaitable
    except exception_type as exc:
        return exc
    except Exception as exc:  # wrong error type
        raise ConformanceFailure(f"{message}: raised {type(exc).__name__} instead of {exception_type.__name__}") from exc
    raise ConformanceFailure(f"{message}: no error was raised")


class _Workspace:
    """A unique task folder so repeated and concurrent runs never collide."""

    def __init__(self) -> None:
        self.task = f"conf-{uuid.uuid4().hex[:10]}"

    def state(self) -> str:
        return f"tasks/{self.task}/state.json"

    def page(self, number: int) -> str:
        return f"tasks/{self.task}/turns/{number:04d}.json"

    def folder(self) -> str:
        return f"tasks/{self.task}"

    def turns(self) -> str:
        return f"tasks/{self.task}/turns"


# basic group: every transport, atomic or not

async def _create_get_roundtrip(t: SubstrateTransport, w: _Workspace) -> None:
    payload = bytes(range(256)) + "héllo \u2603 \U0001f600".encode("utf-8") + b"\x00\x00"
    etag = await t.put(w.state(), payload, expect_etag=None)
    fetched = await t.get(w.state())
    _expect(fetched is not None and fetched.data == payload, "get did not return the exact bytes written")
    _expect(fetched.etag == etag, "the etag returned by put differs from the etag returned by get")
    again = await t.get(w.state())
    _expect(again is not None and again.etag == etag, "the etag is not stable between reads")
    await t.put(w.page(1), b"", expect_etag=None)
    empty = await t.get(w.page(1))
    _expect(empty is not None and empty.data == b"", "an empty object was not stored")
    large = bytes((i * 7) % 251 for i in range(300_000))
    await t.put(w.page(2), large, expect_etag=None)
    stored = await t.get(w.page(2))
    _expect(stored is not None and stored.data == large, "a 300 KB object was not stored exactly")


async def _missing_is_none(t: SubstrateTransport, w: _Workspace) -> None:
    _expect(await t.get(w.state()) is None, "get of a missing path must return None")


async def _create_only_if_absent(t: SubstrateTransport, w: _Workspace) -> None:
    await t.put(w.state(), b"one", expect_etag=None)
    await _expect_raises(PreconditionFailed, t.put(w.state(), b"two", expect_etag=None), "second create")
    fetched = await t.get(w.state())
    _expect(fetched is not None and fetched.data == b"one", "a failed create changed the stored bytes")


async def _replace_needs_matching_etag(t: SubstrateTransport, w: _Workspace) -> None:
    first = await t.put(w.state(), b"v1", expect_etag=None)
    second = await t.put(w.state(), b"v2", expect_etag=first)
    _expect(second != first, "a changed document kept the same etag")
    await _expect_raises(PreconditionFailed, t.put(w.state(), b"v3", expect_etag=first), "replace with a stale etag")
    fetched = await t.get(w.state())
    _expect(fetched is not None and fetched.data == b"v2" and fetched.etag == second, "a stale replace changed the document")
    await _expect_raises(PreconditionFailed, t.put(w.page(9), b"x", expect_etag="no-such-etag"), "replace of a missing path")
    _expect(await t.get(w.page(9)) is None, "a failed replace of a missing path created the file")


async def _delete_semantics(t: SubstrateTransport, w: _Workspace) -> None:
    etag = await t.put(w.state(), b"x", expect_etag=None)
    await _expect_raises(PreconditionFailed, t.delete(w.state(), expect_etag="stale"), "delete with a stale etag")
    _expect(await t.get(w.state()) is not None, "a failed delete removed the file")
    await t.delete(w.state(), expect_etag=etag)
    _expect(await t.get(w.state()) is None, "delete did not remove the file")
    await t.delete(w.state(), expect_etag=None)
    await _expect_raises(PreconditionFailed, t.delete(w.state(), expect_etag="stale"), "conditional delete of a missing file")


async def _list_is_one_level_files_only(t: SubstrateTransport, w: _Workspace, hooks: ConformanceHooks) -> None:
    await t.put(w.state(), b"s", expect_etag=None)
    await t.put(w.page(1), b"p1", expect_etag=None)
    await t.put(w.page(2), b"p2", expect_etag=None)
    await asyncio.sleep(hooks.settle_s)
    folder = await t.list(w.folder())
    _expect([e.path for e in folder] == [w.state()], f"list of {w.folder()} must return only its own files, got {[e.path for e in folder]}")
    turns = await t.list(w.turns())
    _expect([e.path for e in turns] == [w.page(1), w.page(2)], "list of the turns folder is wrong or unsorted")
    _expect([e.size_bytes for e in turns] == [2, 2], "list reported wrong sizes")
    fetched = await t.get(w.page(1))
    _expect(fetched is not None and turns[0].etag == fetched.etag, "the etag in list differs from the etag in get")
    _expect(await t.list(f"tasks/{w.task}-missing") == [], "list of a missing folder must be empty")


async def _unsafe_paths_are_refused(t: SubstrateTransport, w: _Workspace) -> None:
    for path in ("../escape.json", "/abs.json", "tasks/../../x.json", "tasks//double.json", "tasks/./dot.json", "back\\slash.json", ""):
        await _expect_raises(PermanentTransportError, t.put(path, b"x", expect_etag=None), f"put of unsafe path {path!r}")
        await _expect_raises(PermanentTransportError, t.get(path), f"get of unsafe path {path!r}")


async def _changes_are_reported(t: SubstrateTransport, writer: SubstrateTransport, w: _Workspace, hooks: ConformanceHooks) -> None:
    t.set_activity(True)
    first = await t.wait_for_changes(["tasks"], None)
    _expect(bool(first.cursor), "the first wait_for_changes returned no cursor")
    _expect(w.state() not in first.paths, "the first call listed a path that does not exist")
    await writer.put(w.state(), b"hello", expect_etag=None)
    seen: set[str] = set()
    cursor = first.cursor
    deadline = asyncio.get_running_loop().time() + max(hooks.visibility_timeout_s, 2.0)
    while asyncio.get_running_loop().time() < deadline:
        batch = await t.wait_for_changes(["tasks"], cursor)
        seen.update(batch.paths)
        cursor = batch.cursor
        if w.state() in seen:
            break
    _expect(w.state() in seen, "a write was never reported by wait_for_changes")
    quiet = await t.wait_for_changes(["tasks"], cursor)
    _expect(w.state() not in quiet.paths, "an already reported change was reported again")
    t.set_activity(False)


async def _status_is_ok(t: SubstrateTransport, w: _Workspace) -> None:
    status = await t.status()
    _expect(status.state == TransportState.OK, f"status was {status.state.value}: {status.message}")


async def _conflicted_copy_is_ignored(t: SubstrateTransport, w: _Workspace, hooks: ConformanceHooks) -> None:
    await t.put(w.state(), b"real", expect_etag=None)
    await hooks.inject_conflicted_copy(w.state())
    await asyncio.sleep(hooks.settle_s)
    listed = [e.path for e in await t.list(w.folder())]
    _expect(listed == [w.state()], f"a conflicted copy appeared in list: {listed}")
    fetched = await t.get(w.state())
    _expect(fetched is not None and fetched.data == b"real", "a conflicted copy replaced the real document")


async def _duplicate_name_is_never_chosen(t: SubstrateTransport, w: _Workspace, hooks: ConformanceHooks) -> None:
    await t.put(w.state(), b"original", expect_etag=None)
    await hooks.inject_duplicate(w.state())
    try:
        fetched = await t.get(w.state())
    except TransportError:
        return
    raise ConformanceFailure(f"get silently returned one of two files with the same name ({fetched!r})")


# atomic group: only for transports that claim conditional_put

async def _create_race(transports: list[SubstrateTransport], w: _Workspace, rounds: int, width: int) -> None:
    for round_number in range(rounds):
        path = w.page(round_number + 100)
        payloads = [f"writer-{i}".encode() for i in range(width)]
        results = await asyncio.gather(
            *[transports[i % len(transports)].put(path, payloads[i], expect_etag=None) for i in range(width)],
            return_exceptions=True,
        )
        winners = [i for i, r in enumerate(results) if isinstance(r, str)]
        losers = [r for r in results if not isinstance(r, str)]
        _expect(len(winners) == 1, f"create race round {round_number}: {len(winners)} writers won, expected exactly 1")
        _expect(all(isinstance(r, PreconditionFailed) for r in losers), "create race: a loser failed with an error other than PreconditionFailed")
        stored = await transports[0].get(path)
        _expect(stored is not None and stored.data == payloads[winners[0]], "create race: the stored bytes are not the winner's")


async def _replace_race(transports: list[SubstrateTransport], w: _Workspace, rounds: int, width: int) -> None:
    for round_number in range(rounds):
        path = w.page(round_number + 400)
        etag = await transports[0].put(path, b"base", expect_etag=None)
        payloads = [f"replace-{i}".encode() for i in range(width)]
        results = await asyncio.gather(
            *[transports[i % len(transports)].put(path, payloads[i], expect_etag=etag) for i in range(width)],
            return_exceptions=True,
        )
        winners = [i for i, r in enumerate(results) if isinstance(r, str)]
        _expect(len(winners) == 1, f"replace race round {round_number}: {len(winners)} writers won with the same etag, expected exactly 1")
        _expect(
            all(isinstance(r, PreconditionFailed) for r in results if not isinstance(r, str)),
            "replace race: a loser failed with an error other than PreconditionFailed",
        )
        stored = await transports[0].get(path)
        _expect(stored is not None and stored.data == payloads[winners[0]], "replace race: the stored bytes are not the winner's")


async def _delete_versus_replace_race(transports: list[SubstrateTransport], w: _Workspace, rounds: int) -> None:
    for round_number in range(rounds):
        path = w.page(round_number + 700)
        etag = await transports[0].put(path, b"base", expect_etag=None)
        results = await asyncio.gather(
            transports[0].delete(path, expect_etag=etag),
            transports[1 % len(transports)].put(path, b"replacement", expect_etag=etag),
            return_exceptions=True,
        )
        failures = [r for r in results if isinstance(r, BaseException)]
        _expect(len(failures) == 1 and isinstance(failures[0], PreconditionFailed), "delete versus replace: exactly one must lose with PreconditionFailed")
        stored = await transports[0].get(path)
        if isinstance(results[0], BaseException):
            _expect(stored is not None and stored.data == b"replacement", "delete versus replace: the replacement was lost")
        else:
            _expect(stored is None, "delete versus replace: the file still exists after a successful delete")


async def run_suite(
    factory: TransportFactory,
    *,
    atomic: bool,
    hooks: Optional[ConformanceHooks] = None,
    rounds: int = MIN_ATOMIC_ROUNDS,
    instances: int = 4,
    race_width: int = RACE_WIDTH,
) -> ConformanceReport:
    """Runs the basic group, then the atomic group when ``atomic`` is true. Raises ConformanceFailure naming the first broken behavior."""
    hooks = hooks or ConformanceHooks()
    transports = [await factory() for _ in range(max(2, instances))]
    primary = transports[0]
    report = ConformanceReport()

    async def run(name: str, awaitable: Awaitable[None]) -> None:
        try:
            await awaitable
        except ConformanceFailure as exc:
            raise ConformanceFailure(f"{name}: {exc}") from exc
        report.passed.append(name)

    await run("create_get_roundtrip", _create_get_roundtrip(primary, _Workspace()))
    await run("missing_is_none", _missing_is_none(primary, _Workspace()))
    await run("create_only_if_absent", _create_only_if_absent(primary, _Workspace()))
    await run("replace_needs_matching_etag", _replace_needs_matching_etag(primary, _Workspace()))
    await run("delete_semantics", _delete_semantics(primary, _Workspace()))
    await run("list_is_one_level_files_only", _list_is_one_level_files_only(primary, _Workspace(), hooks))
    await run("unsafe_paths_are_refused", _unsafe_paths_are_refused(primary, _Workspace()))
    await run("changes_are_reported", _changes_are_reported(primary, transports[1], _Workspace(), hooks))
    await run("status_is_ok", _status_is_ok(primary, _Workspace()))
    await run("cross_instance_visibility", _cross_instance_visibility(transports, hooks))
    if hooks.inject_conflicted_copy is not None:
        await run("conflicted_copy_is_ignored", _conflicted_copy_is_ignored(primary, _Workspace(), hooks))
    else:
        report.skipped.append("conflicted_copy_is_ignored")
    if hooks.inject_duplicate is not None:
        await run("duplicate_name_is_never_chosen", _duplicate_name_is_never_chosen(primary, _Workspace(), hooks))
    else:
        report.skipped.append("duplicate_name_is_never_chosen")

    if atomic:
        await run("atomic_create_race", _create_race(transports, _Workspace(), rounds, race_width))
        await run("atomic_replace_race", _replace_race(transports, _Workspace(), rounds, race_width))
        await run("atomic_delete_versus_replace_race", _delete_versus_replace_race(transports, _Workspace(), rounds))
        report.atomic_group_passed = True
        report.atomic_rounds = rounds
    else:
        report.skipped.extend(["atomic_create_race", "atomic_replace_race", "atomic_delete_versus_replace_race"])
    return report


async def _cross_instance_visibility(transports: list[SubstrateTransport], hooks: ConformanceHooks) -> None:
    """A write by one client is readable by another client of the same storage, with the same bytes and etag."""
    w = _Workspace()
    etag = await transports[0].put(w.state(), b"shared", expect_etag=None)
    for other in transports[1:]:
        fetched = None
        deadline = asyncio.get_running_loop().time() + hooks.visibility_timeout_s
        while True:
            fetched = await other.get(w.state())
            if fetched is not None or asyncio.get_running_loop().time() >= deadline:
                break
            await asyncio.sleep(0.01)
        _expect(fetched is not None and fetched.data == b"shared", "another client never saw the write")
        _expect(fetched.etag == etag, "another client saw a different etag for the same content")
