"""A confirmation the model asks for and only deterministic code can grant.

The benchmark in `.cursor/plans/voice-orchestrator/00-p0-findings.md` showed local models start irreversible actions without asking. So the gate lives here: the orchestrator may call `ask`, but a grant comes only from `resolve`, which the voice session calls after matching a plain yes or no phrase from the accepted speaker. A guarded tool refuses until `authorizes` is true for exactly the tasks the user was asked about.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Callable, Iterable, Optional

ASK_TTL_SECONDS = 60.0
GRANT_TTL_SECONDS = 120.0


@dataclass
class ConfirmationRequest:
    id: str
    question: str
    task_ids: frozenset[str]
    expires_at: float
    granted: bool = False
    spent: set[str] = field(default_factory=set)


class ConfirmationLedger:
    def __init__(self, clock: Callable[[], float]) -> None:
        self._clock = clock
        self._pending: Optional[ConfirmationRequest] = None
        self._granted: list[ConfirmationRequest] = []

    def ask(self, question: str, task_ids: Iterable[str] = ()) -> ConfirmationRequest:
        """Record a question for the user. A new question replaces any unanswered one."""
        request = ConfirmationRequest(
            id=str(uuid.uuid4()),
            question=question.strip(),
            task_ids=frozenset(str(task_id).strip() for task_id in task_ids if str(task_id).strip()),
            expires_at=self._clock() + ASK_TTL_SECONDS,
        )
        self._pending = request
        return request

    @property
    def pending(self) -> Optional[ConfirmationRequest]:
        if self._pending is not None and self._clock() > self._pending.expires_at:
            self._pending = None
        return self._pending

    def resolve(self, answer: bool) -> Optional[ConfirmationRequest]:
        """Apply the user's spoken yes or no to the pending question. Only the voice session calls this."""
        request = self.pending
        self._pending = None
        if request is None:
            return None
        if answer:
            request.granted = True
            request.expires_at = self._clock() + GRANT_TTL_SECONDS
            self._granted.append(request)
        return request

    def authorizes(self, task_ids: Iterable[str]) -> bool:
        """True when every id was named in a granted, unexpired question and has not already been acted on."""
        wanted = {str(task_id).strip() for task_id in task_ids}
        if not wanted or "" in wanted:
            return False
        now = self._clock()
        self._granted = [request for request in self._granted if now <= request.expires_at]
        for request in self._granted:
            if wanted <= (request.task_ids - request.spent):
                return True
        return False

    def spend(self, task_ids: Iterable[str]) -> None:
        wanted = {str(task_id).strip() for task_id in task_ids}
        for request in self._granted:
            request.spent |= wanted & request.task_ids

    def clear(self) -> None:
        self._pending = None
        self._granted.clear()
