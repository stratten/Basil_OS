"""Tracks what the conversation is currently about and what was set aside, so "go back to that" can be resolved."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

MAX_PARKED = 8


@dataclass(frozen=True)
class FocusItem:
    kind: str  # "task" or "topic"
    title: str
    task_id: Optional[str] = None


@dataclass
class FocusState:
    active: Optional[FocusItem] = None
    parked: list[FocusItem] = field(default_factory=list)

    def set_active(self, item: Optional[FocusItem]) -> None:
        self.active = item

    def park(self) -> Optional[FocusItem]:
        """Set the active focus aside. Returns the parked item, or None when nothing was in focus."""
        if self.active is None:
            return None
        parked = self.active
        self.parked = [item for item in self.parked if item != parked] + [parked]
        self.parked = self.parked[-MAX_PARKED:]
        self.active = None
        return parked

    def resume(self, task_id: Optional[str]) -> Optional[FocusItem]:
        """Bring a parked focus back. With a task id, that item; otherwise the most recently parked one."""
        chosen: Optional[FocusItem] = None
        if task_id is not None:
            for item in reversed(self.parked):
                if item.task_id == task_id:
                    chosen = item
                    break
        elif self.parked:
            chosen = self.parked[-1]
        if chosen is None:
            return None
        self.parked = [item for item in self.parked if item != chosen]
        if self.active is not None and self.active != chosen:
            self.parked = (self.parked + [self.active])[-MAX_PARKED:]
        self.active = chosen
        return chosen

    def forget_task(self, task_id: str) -> None:
        self.parked = [item for item in self.parked if item.task_id != task_id]
        if self.active is not None and self.active.task_id == task_id:
            self.active = None

    def snapshot(self) -> dict:
        def encode(item: Optional[FocusItem]):
            return None if item is None else {"kind": item.kind, "title": item.title, "task_id": item.task_id}

        return {"active": encode(self.active), "parked": [encode(item) for item in self.parked]}
