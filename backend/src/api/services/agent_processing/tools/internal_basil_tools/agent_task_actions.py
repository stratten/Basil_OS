"""Stop, archive, unarchive and delete other Agent Tasks on behalf of a running agent.

Each call returns one outcome per id it was given. An outcome is "done", "unchanged" (nothing needed doing), "refused" (a rule or the user said no), "not_found", or "failed", so a race between listing and acting is reported as it happened and never as success. A chain the caller itself belongs to is never touched.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.list_filters import ACTIVE_STATUSES
from api.services.agent_follow_ups.agent_task_list_events import notify_agent_tasks_changed
from api.services.agent_follow_ups.archive_follow_ups import cancel_scheduled_follow_ups_for_archived_chain
from api.services.agent_follow_ups.follow_up_events import notify_follow_ups_changed

from ..safety.task_deletion_approval import request_task_deletion_approval

logger = logging.getLogger(__name__)

ACTIONS = ("stop", "archive", "unarchive", "delete")
MAX_TASKS_PER_CALL = 50
_PAST_TENSE = {"stop": "stopped", "archive": "archived", "unarchive": "unarchived", "delete": "deleted"}
DEFAULT_STOP_REASON = "Stopped by an agent at the user's request"
OWN_CHAIN_REFUSAL = "This is the task you are running, or part of its chain, so it was left alone. Finish your answer and tell the user to handle it themselves."


@dataclass
class Chain:
    """One chain as the actions see it: its root, every task id in it, and what state it is in."""

    root_id: str
    task_ids: List[str]
    title: str
    status: str
    active: bool
    requested_ids: List[str] = field(default_factory=list)


@dataclass
class ManagementEnvironment:
    knowledge_service: Any
    canceler: Any
    current_root_id: Optional[str]
    current_agent_task_id: Optional[str]


def resolve_canceler(submission_service: Any) -> Any:
    """The service that can cancel a chain durably, or None.

    A running task is handed the orchestrator's delegation wrapper, which has no cancel entry point, so the application's top-level submission service is the last place looked.
    """
    for candidate in (submission_service, getattr(submission_service, "_submission_service", None)):
        if callable(getattr(candidate, "cancel_agent_task_durably", None)):
            return candidate
    try:
        from api.main import app  # late import to avoid an import cycle

        top_level = getattr(app.state, "agent_task_submission_service", None)
    except Exception as exc:
        logger.debug("Could not read the application's task submission service: %s", exc)
        return None
    return top_level if callable(getattr(top_level, "cancel_agent_task_durably", None)) else None


def _outcome(task_id: str, outcome: str, detail: str) -> Dict[str, Any]:
    return {"task_id": task_id, "outcome": outcome, "detail": detail}


def _for_chain(chain: Chain, outcome: str, detail: str) -> List[Dict[str, Any]]:
    return [_outcome(task_id, outcome, detail) for task_id in chain.requested_ids]


async def _load_chains(env: ManagementEnvironment, task_ids: Sequence[str]) -> tuple[Dict[str, Chain], List[Dict[str, Any]]]:
    """The distinct chains the ids belong to, plus a not_found or failed outcome for each id that could not be resolved."""
    service = env.knowledge_service.agent_task_service
    chains: Dict[str, Chain] = {}
    unresolved: List[Dict[str, Any]] = []
    for task_id in task_ids:
        try:
            task = await service.get_agent_task(task_id)
            if task is None:
                unresolved.append(_outcome(task_id, "not_found", "No Agent Task has this id."))
                continue
            root_id = getattr(task, "root_task_id", None) or task.id
            if root_id not in chains:
                members = list(await service.get_agent_task_chain(root_id)) or [task]
                root = next((member for member in members if member.id == root_id), members[0])
                chains[root_id] = Chain(
                    root_id=root_id,
                    task_ids=[member.id for member in members],
                    title=(getattr(root, "title", None) or getattr(root, "original_prompt", None) or "Untitled task"),
                    status=str(getattr(members[-1], "status", "") or ""),
                    active=any(str(getattr(member, "status", "")) in ACTIVE_STATUSES for member in members),
                )
            chains[root_id].requested_ids.append(task_id)
        except Exception as exc:
            logger.warning("Could not look up Agent Task %s: %s", task_id, exc, exc_info=True)
            unresolved.append(_outcome(task_id, "failed", f"The task could not be looked up: {exc}"))
    return chains, unresolved


def _is_own_chain(env: ManagementEnvironment, chain: Chain) -> bool:
    return bool(
        (env.current_root_id and chain.root_id == env.current_root_id)
        or (env.current_agent_task_id and env.current_agent_task_id in chain.task_ids)
    )


async def _cancel_follow_ups(env: ManagementEnvironment, root_id: str, reason: str) -> int:
    """End the chain's scheduled follow-up checks so a check cannot revive it; a failure is logged and counts as none."""
    try:
        canceled = await env.knowledge_service.agent_task_follow_up_repository.cancel_pending_for_root(root_id, reason=reason)
        if canceled:
            await notify_follow_ups_changed([root_id])
        return int(canceled or 0)
    except Exception as exc:
        logger.warning("Could not cancel scheduled follow-ups for %s: %s", root_id, exc)
        return 0


async def _stop_chain(env: ManagementEnvironment, chain: Chain, reason: str) -> List[Dict[str, Any]]:
    if env.canceler is None:
        return _for_chain(chain, "failed", "Stopping is unavailable right now.")
    follow_ups = await _cancel_follow_ups(env, chain.root_id, "Task stopped")
    follow_up_note = f" {follow_ups} scheduled follow-up check{'s were' if follow_ups != 1 else ' was'} also canceled." if follow_ups else ""
    if not chain.active:
        return _for_chain(chain, "unchanged", f"It was not running ({chain.status or 'finished'}).{follow_up_note}")
    result = await env.canceler.cancel_agent_task_durably(chain.root_id, reason)
    canceled = list(result.get("canceled_task_ids") or []) if isinstance(result, dict) else []
    if not canceled:
        return _for_chain(chain, "unchanged", f"Nothing in it was running when the stop was made (its status is {chain.status or 'unknown'}), so nothing was canceled.{follow_up_note}")
    return _for_chain(chain, "done", f"Stopped.{follow_up_note}")


async def _archive_chain(env: ManagementEnvironment, chain: Chain, archive: bool) -> List[Dict[str, Any]]:
    service = env.knowledge_service.agent_task_service
    outcome = await (service.archive_agent_task_chain(chain.root_id) if archive else service.unarchive_agent_task_chain(chain.root_id))
    if outcome == "not_found":
        return _for_chain(chain, "not_found", "It no longer exists.")
    if outcome == "active":
        return _for_chain(chain, "refused", "It is still running or waiting. Stop it first, then archive it.")
    if archive:
        await cancel_scheduled_follow_ups_for_archived_chain(env.knowledge_service, chain.root_id)
    return _for_chain(chain, "done", "Archived." if archive else "Moved back to the main list.")


async def _delete_chain(env: ManagementEnvironment, chain: Chain) -> List[Dict[str, Any]]:
    if chain.active:
        if env.canceler is None:
            return _for_chain(chain, "failed", "It is still running and could not be stopped, so it was not deleted.")
        await env.canceler.cancel_agent_task_durably(chain.root_id, "Deleted by an agent at the user's request")
    deleted = await env.knowledge_service.agent_task_service.delete_agent_task(agent_task_id=chain.root_id, cascade=True)
    if not deleted:
        return _for_chain(chain, "not_found", "It no longer exists.")
    await _cancel_follow_ups(env, chain.root_id, "Task deleted")
    turns = len(chain.task_ids)
    return _for_chain(chain, "done", f"Deleted with its {turns} turn{'s' if turns != 1 else ''}.")


def _delete_card_entry(chain: Chain) -> Dict[str, Any]:
    return {"id": chain.root_id, "title": chain.title, "status": chain.status, "turns": len(chain.task_ids)}


async def manage_tasks(
    env: ManagementEnvironment,
    *,
    action: str,
    task_ids: Sequence[str],
    reason: Optional[str],
) -> Dict[str, Any]:
    """Apply ``action`` to the chains the ids belong to and return one outcome per id."""
    ids = list(dict.fromkeys(str(task_id).strip() for task_id in task_ids if str(task_id or "").strip()))
    if action not in ACTIONS:
        return {"success": False, "error": f"action must be one of {', '.join(ACTIONS)}."}
    if not ids:
        return {"success": False, "error": "task_ids is required. Call find_agent_tasks first and pass the ids it returned."}
    if len(ids) > MAX_TASKS_PER_CALL:
        return {"success": False, "error": f"At most {MAX_TASKS_PER_CALL} tasks per call, and {len(ids)} were given. Nothing was changed; split the list and call again."}

    chains, outcomes = await _load_chains(env, ids)
    eligible: List[Chain] = []
    for chain in chains.values():
        if _is_own_chain(env, chain):
            outcomes.extend(_for_chain(chain, "refused", OWN_CHAIN_REFUSAL))
        else:
            eligible.append(chain)

    approval_note = ""
    if action == "delete" and eligible:
        approved, approval_note = await request_task_deletion_approval(
            tasks=[_delete_card_entry(chain) for chain in eligible],
            reason=reason,
            agent_task_id=env.current_agent_task_id,
            root_task_id=env.current_root_id,
        )
        if not approved:
            for chain in eligible:
                outcomes.extend(_for_chain(chain, "refused", approval_note))
            eligible = []

    changed_roots: List[str] = []
    changed_task_ids: List[str] = []
    for chain in eligible:
        try:
            if action == "stop":
                chain_outcomes = await _stop_chain(env, chain, (reason or "").strip() or DEFAULT_STOP_REASON)
            elif action == "delete":
                chain_outcomes = await _delete_chain(env, chain)
            else:
                chain_outcomes = await _archive_chain(env, chain, archive=(action == "archive"))
        except Exception as exc:
            logger.warning("Could not %s Agent Task chain %s: %s", action, chain.root_id, exc, exc_info=True)
            chain_outcomes = _for_chain(chain, "failed", f"It could not be {_PAST_TENSE[action]}: {exc}")
        outcomes.extend(chain_outcomes)
        if action != "stop" and any(item["outcome"] == "done" for item in chain_outcomes):
            changed_roots.append(chain.root_id)
            changed_task_ids.extend(chain.task_ids)

    if changed_roots:
        await notify_agent_tasks_changed(action, changed_roots, changed_task_ids)

    order = {task_id: index for index, task_id in enumerate(ids)}
    outcomes.sort(key=lambda item: order.get(item["task_id"], len(order)))
    counts: Dict[str, int] = {}
    for item in outcomes:
        counts[item["outcome"]] = counts.get(item["outcome"], 0) + 1
    result: Dict[str, Any] = {
        "success": counts.get("done", 0) > 0 or counts.get("unchanged", 0) > 0,
        "action": action,
        "counts": counts,
        "outcomes": outcomes,
        "message": "Report to the user exactly which tasks were changed and which were not, and why, using these outcomes.",
    }
    if approval_note:
        result["approval"] = approval_note
    return result
