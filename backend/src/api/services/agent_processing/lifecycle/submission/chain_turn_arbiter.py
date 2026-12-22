"""One active user turn per chain: a new follow-up replaces the user turn it follows when that turn is still active.

A reply that can reach a working run goes to it as a note (see `entity_reply.deliver_to_task` and the run-control routes), so the chain keeps one turn. What reaches the submission service as a new turn while an earlier user turn is still active is a follow-up that could not be a note: the earlier turn was still starting, was waiting on the user, or was paused, or the caller did not know. This module stops that earlier turn, marks it superseded, and records what it asked and what it had already done, so the new turn can carry its unfinished work forward without repeating an action that already happened.

Only ordinary user turns are replaced. A turn with an origin (a scheduled run, an agent's own follow-up, a to-do) and a delegated child run are separate work that happens to share the chain, so they are left alone, as are turns waiting on delegated work.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from typing import Any, AsyncIterator, Dict, List, Mapping, Optional

from api.core.utc_time import utc_now_naive_iso

logger = logging.getLogger(__name__)

# A user turn in one of these statuses is replaced by the follow-up that arrives after it. A turn waiting on delegated work is not: its delegated children are separate work the user started, so it is left to finish.
SUPERSEDABLE_TURN_STATUSES = frozenset({"capturing", "routing", "processing", "awaiting_user_input", "paused"})
SUPERSEDED_REASON = "Superseded by a newer follow-up"
MAX_ACTIONS_RECORDED = 30
MAX_TEXT_CHARS = 600


def _clip(value: Any, limit: int = MAX_TEXT_CHARS) -> str:
    text = str(value or "").strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def executed_actions(timeline: Any) -> List[str]:
    """The tool calls a turn had made, oldest first, as short lines such as "Completed: Send email" or "Started, not finished: Delete file".

    A call that has a result entry is reported by its result. A call with no result was still running when the turn stopped, and it may or may not have taken effect, so it is reported as such rather than left out.
    """
    if not isinstance(timeline, list):
        return []
    started: Dict[str, str] = {}
    finished: Dict[str, str] = {}
    order: List[str] = []
    for entry in timeline:
        if not isinstance(entry, Mapping):
            continue
        kind = entry.get("detail_kind")
        if kind not in ("tool_input", "tool_result") or entry.get("type") != "step":
            continue
        entry_id = str(entry.get("id") or "")
        summary = _clip(entry.get("summary") or entry.get("content"), 200)
        if not entry_id or not summary:
            continue
        if kind == "tool_input":
            started[entry_id] = summary
            if entry_id not in order:
                order.append(entry_id)
        else:
            call_id = entry_id[: -len("_result")] if entry_id.endswith("_result") else entry_id
            finished[call_id] = summary
            if call_id not in order:
                order.append(call_id)
    lines: List[str] = []
    for call_id in order:
        if call_id in finished:
            lines.append(finished[call_id])
        else:
            lines.append(f"Started, not finished: {started[call_id]}")
    return lines[-MAX_ACTIONS_RECORDED:]


def supersession_payload(turn: Any, superseded_by: str) -> Dict[str, Any]:
    """What is stored as a superseded turn's result, which is also what the next turn reads about it."""
    payload: Dict[str, Any] = {
        "canceled": True,
        "superseded": True,
        "superseded_by": superseded_by,
        "cancellation_reason": SUPERSEDED_REASON,
        "canceled_at": utc_now_naive_iso(),
        "request": _clip(getattr(turn, "transcribed_prompt", None) or getattr(turn, "original_prompt", None)),
        "executed_actions": executed_actions(getattr(turn, "execution_timeline", None)),
    }
    previous = getattr(turn, "result_data", None)
    checkpoint = previous.get("checkpoint_data") if isinstance(previous, dict) else None
    question = checkpoint.get("prompt") if isinstance(checkpoint, dict) else None
    if question:
        payload["was_waiting_on_user"] = _clip(question)
    return payload


class ChainTurnArbiter:
    """Serializes follow-up submissions per chain and replaces the user turn a new follow-up follows."""

    def __init__(self, *, db_service: Any, orchestrator: Any) -> None:
        self._db_service = db_service
        self._orchestrator = orchestrator
        # root id -> [lock, number of submissions holding or waiting for it]
        self._slots: Dict[str, List[Any]] = {}

    @contextlib.asynccontextmanager
    async def chain_slot(self, root_task_id: str) -> AsyncIterator[None]:
        """Hold the chain's slot while a follow-up is arbitrated and its row is stored, so two submissions at once are settled one after the other and the second sees the first."""
        slot = self._slots.get(root_task_id)
        if slot is None:
            slot = [asyncio.Lock(), 0]
            self._slots[root_task_id] = slot
        slot[1] += 1
        try:
            async with slot[0]:
                yield
        finally:
            slot[1] -= 1
            if slot[1] == 0 and self._slots.get(root_task_id) is slot:
                del self._slots[root_task_id]

    async def _is_delegated_child(self, agent_task_id: str) -> bool:
        repository = getattr(self._db_service, "delegated_agent_repository", None)
        lookup = getattr(repository, "get_run_for_child", None)
        if lookup is None:
            return False
        try:
            return await lookup(agent_task_id) is not None
        except Exception:
            # When it cannot be told, the turn is left running. Stopping a delegated child by mistake is worse than leaving an ordinary turn active.
            logger.warning("Could not tell whether %s is a delegated child; leaving it running", agent_task_id, exc_info=True)
            return True

    async def supersede_active_turns(self, root_task_id: str, new_agent_task_id: str) -> List[str]:
        """Stop every active ordinary user turn in the chain except `new_agent_task_id`, marking each superseded by it. Returns the ids stopped."""
        chain = await self._db_service.get_agent_task_chain(root_task_id)
        stopped: List[str] = []
        for turn in chain or []:
            if turn.id == new_agent_task_id or turn.status not in SUPERSEDABLE_TURN_STATUSES:
                continue
            if getattr(turn, "origin_type", None):
                continue
            if await self._is_delegated_child(turn.id):
                continue
            try:
                changed = await self._orchestrator.supersede_agent_task(turn.id, new_agent_task_id, supersession_payload(turn, new_agent_task_id))
            except Exception:
                logger.exception("Could not supersede turn %s for %s", turn.id, new_agent_task_id)
                continue
            if changed:
                stopped.append(turn.id)
        if stopped:
            logger.info("↪️ Follow-up %s superseded %s earlier active turn(s) in chain %s: %s", new_agent_task_id, len(stopped), root_task_id, ", ".join(stopped))
        return stopped

    async def chain_root_for(self, root_task_id: Optional[str], previous_task_id: Optional[str]) -> Optional[str]:
        """The chain root a follow-up joins, resolved the way the submission service resolves it, or None when it starts no chain."""
        if not root_task_id:
            return None
        record = await self._db_service.get_agent_task(root_task_id)
        if record is None and previous_task_id and previous_task_id != root_task_id:
            record = await self._db_service.get_agent_task(previous_task_id)
        if record is None:
            return None
        return str(record.root_task_id or record.id)
