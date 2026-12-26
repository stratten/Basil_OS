"""The narrow interfaces between the substrate and the rest of Basil.

The substrate never imports route handlers or repositories. It reads tasks through ``TaskSource`` and acts through ``CommandDispatcher``, so
tests use fakes and the real adapter (``loopback_adapter``) is the single place that knows Basil's HTTP routes.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Protocol, Tuple


@dataclass(frozen=True)
class WaitingEntry:
    """One thing a task is waiting on, read from the executor's own durable records.

    ``action`` is the exact object the phone is shown and the hash covers. ``sensitive`` items are listed so the phone can say "needs the
    desktop" but can never be answered remotely.
    """

    item_id: str
    kind: str  # approval, clarification, command_input, checklist_decision, provider_interaction
    summary: str
    detail: str
    risk: str  # low, medium, high, unknown
    action: Dict[str, Any]
    expected_revision: int
    created_at: str
    expires_at: Optional[str] = None
    sensitive: bool = False
    options: Optional[Tuple[Tuple[str, str], ...]] = None  # (value, label) for checklist decisions
    fields: Optional[Tuple[Dict[str, Any], ...]] = None  # for provider interactions: name, label, required, kind, choices


@dataclass(frozen=True)
class TurnEntry:
    turn_id: str
    role: str
    text: str
    at: str


@dataclass(frozen=True)
class ChecklistEntry:
    item_id: str
    title: str
    status: str


@dataclass(frozen=True)
class ArtifactEntry:
    artifact_id: str
    name: str
    kind: str
    size_bytes: int


@dataclass(frozen=True)
class TaskSnapshot:
    task_id: str  # the chain's root task id; the phone controls the chain
    title: str
    status: str
    created_at: str
    updated_at: str
    origin_platform: str = ""
    waiting: Tuple[WaitingEntry, ...] = ()
    turns: Tuple[TurnEntry, ...] = ()
    checklist: Tuple[ChecklistEntry, ...] = ()
    links: Tuple[Dict[str, str], ...] = ()
    result_summary: Optional[str] = None
    artifacts: Tuple[ArtifactEntry, ...] = ()
    can_pause: bool = False
    can_resume: bool = False
    can_cancel: bool = False
    can_send_note: bool = False
    can_retry: bool = False
    # The newest turn's own id, which run-control routes and approvals address.
    current_turn_id: Optional[str] = None


class TaskSource(Protocol):
    async def list_chain_ids(self) -> List[str]:
        """Root task ids of the chains worth publishing: active ones and the most recent finished ones."""
        ...

    async def snapshot(self, task_id: str) -> Optional[TaskSnapshot]: ...


@dataclass(frozen=True)
class DispatchResult:
    status: str  # "applied" or "rejected"
    reason_code: Optional[str] = None
    message: str = ""
    result: Dict[str, Any] = field(default_factory=dict)

    @staticmethod
    def applied(message: str = "", result: Optional[Dict[str, Any]] = None) -> "DispatchResult":
        return DispatchResult("applied", None, message, result or {})

    @staticmethod
    def rejected(reason_code: str, message: str = "") -> "DispatchResult":
        return DispatchResult("rejected", reason_code, message[:500], {})


class CommandDispatcher(Protocol):
    async def start_task(self, prompt: str, origin_peer_id: str) -> DispatchResult: ...

    async def follow_up(self, task: TaskSnapshot, text: str) -> DispatchResult: ...

    async def decide_approval(self, task: TaskSnapshot, entry: WaitingEntry, approved: bool, note: str) -> DispatchResult: ...

    async def answer_clarification(self, task: TaskSnapshot, entry: WaitingEntry, text: str) -> DispatchResult: ...

    async def answer_command_input(self, task: TaskSnapshot, entry: WaitingEntry, action: str, value: Optional[str]) -> DispatchResult: ...

    async def answer_provider_interaction(
        self, task: TaskSnapshot, entry: WaitingEntry, outcome: str, values: Dict[str, str]
    ) -> DispatchResult: ...

    async def submit_checklist_decisions(
        self, task: TaskSnapshot, decisions: List[Tuple[WaitingEntry, str, str]]
    ) -> DispatchResult: ...

    async def send_note(self, task: TaskSnapshot, text: str) -> DispatchResult: ...

    async def run_control(self, task: TaskSnapshot, action: str) -> DispatchResult:
        """``action`` is one of pause, resume, cancel, retry."""
        ...
