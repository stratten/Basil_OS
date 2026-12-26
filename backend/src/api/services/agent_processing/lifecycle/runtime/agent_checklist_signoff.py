"""The outcome verifier's authority over the task checklist.

The checklist records what still needs to happen as a result of the request and of what the agent or the user found, not what the agent did. The agent keeps it current while it works, but it cannot grade its own proposals, so the verifier signs off after the answer is delivered: it confirms an item done only when its outcome verifiably happened, reopens an item the agent closed too early, and adds an item for an outcome nobody tracked. This module holds the rules the verifier is given, the parser for its decisions, and the code that applies them.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work import checklist_decisions
from api.core.logging.api_logger import api_logger

from .agent_checklist_ids import strip_item_id_prefix

logger = logging.getLogger(__name__)
decision_logger = api_logger.getChild("checklist_signoff")

SIGNOFF_ACTOR = "system"
SIGNOFF_EVENT_PREFIX = "Outcome check"
MAX_REVIEW_UPDATES = 30
MAX_REVIEW_NEW_ITEMS = 10
MAX_REASON_CHARS = 200
MAX_TITLE_CHARS = 200
MAX_DETAIL_CHARS = 500
MIN_ITEM_PREFIX_CHARS = 6
UPDATE_STATUSES = ("pending", "in_progress", "waiting_external", "waiting_user", "done", "dropped")
NEW_ITEM_STATUSES = ("pending", "in_progress", "waiting_external", "waiting_user")

SIGNOFF_RULES = (
    "You also sign off on this checklist. It records what still needs to happen as a result of the request and of what the agent or the user found, not a log of what the agent did. "
    "Go through EVERY open item in the block on every pass, not only the items this turn touched. For each one, ask whether anything you can see (the DELIVERED RESPONSE, the tool trace, what the user said in this chain, and the chain context) shows that its outcome happened, was decided, no longer applies, or is now blocked on something different. "
    "Mark an item done with basis verified when its outcome verifiably happened: a write the tool trace shows succeeded, or a decision the user stated. "
    "Mark an item done with basis inferred when what you can see states positively that the outcome happened or the user plainly indicated it, such as the response reporting the thread archived or the user's later message saying to leave it alone. Say in the reason what you relied on, because the user sees inferred items marked and can reopen them. Never infer done from silence, or from an item merely no longer being mentioned. "
    "A proposal, draft, or recommendation does not complete an item. The agent's own judgment that nothing is needed does not complete an item: the user must have said so, or the action must have been carried out. "
    "Use waiting_user only when the agent cannot take the next step without a specific decision, approval, or piece of information from the user that available tools could not determine and that the response asked for, and put that question in waiting_on. Never use waiting_user merely to ask permission for read-only research or to ask for facts (such as local machine specs, files, or service state) the agent could have inspected itself. If the agent has a next step of its own, or only proposed something and has not asked the user to decide it, use pending or in_progress instead. "
    "Use dropped only when the outcome no longer applies. "
    "The checklist is for what the agent or the user still has to do, not a ledger of what other people owe, so waiting for someone to reply is not an item. When the agent's own step is complete and all that remains is another party's answer, mark the item done: a waiting_external item whose waiting_on is only someone's reply, with no follow-up date shown, means the agent's step is finished, so mark it done with basis inferred and say in the reason that it was waiting only on a reply. A reply or draft that was only saved and not sent is not a finished step; that item waits on the user's send approval, so use waiting_user. Keep a waiting_external item open only when it shows a follow-up date, which means the agent promised to check back, and mark it done once that date has passed and the agent checked or the other party answered. "
    "Add an entry to new_items for each outcome the request or the findings imply that no item covers and that the agent or the user still has to do, such as a follow-up the delivered response asks the user to do. When a waiting_user item relevant to this turn's request or delivered response (new, updated, or already waiting_user with (no proposal)) asks the user for a concrete decision, approval, choice, or draft review laid out in the delivered response, attaching a proposal object ({prompt, input_type: yes_no|selection|choice|text, options, suggested, details_markdown}) is optional but strongly encouraged whenever a structured card would help the user weigh in from the Decisions view; leave proposal off for open-ended user actions outside the app (such as making a phone call) that do not fit a structured decision, and do not attach proposals to unrelated or parked waiting_user items from earlier workstreams that this turn did not raise. Never add an item for something the agent merely did, never add one for a reply that is only awaited, and a request that was a single quick action implies no outcomes to add. "
    "In checklist_review.items list items whose status should change, or existing waiting_user items marked (no proposal) that belong to this turn's focus and delivered response where attaching a helpful proposal improves the Decisions view, using the id exactly as shown, with a one-sentence reason, and include basis (verified or inferred) when the status is done; leave correct items out. Items marked (edited by the user) cannot be changed. An item marked (inferred done) was closed on judgment earlier: reopen it only when what you can see contradicts that. "
    "checklist_review never changes outcome, should_retry, or continuation_instructions."
)


def _clip(value: Any, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


def _clean_optional_proposal(raw: Any) -> Optional[Dict[str, Any]]:
    """Validate an optional verifier proposal and return it in set_proposal input shape; ignore malformed payloads so sign-off never fails."""
    if not isinstance(raw, dict) or not raw:
        return None
    try:
        normalized = checklist_decisions.normalize_proposal(raw)
    except ValueError:
        return None
    suggested_obj = normalized.get("suggested") or {}
    if normalized["input_type"] == "text":
        suggested_input: Any = suggested_obj.get("text") or ""
    else:
        selected = list(suggested_obj.get("selected") or [])
        suggested_input = selected if normalized.get("allow_multiple") else (selected[0] if selected else None)
    cleaned: Dict[str, Any] = {
        "prompt": normalized["prompt"],
        "input_type": normalized["input_type"],
        "options": normalized["options"],
        "allow_multiple": normalized["allow_multiple"],
        "details_markdown": normalized["details_markdown"],
    }
    if suggested_input:
        cleaned["suggested"] = suggested_input
    return cleaned


def parse_checklist_review(evaluation: Dict[str, Any]) -> Optional[Dict[str, List[Dict[str, Any]]]]:
    """The verifier's checklist decisions, cleaned and capped, or None when it made none."""
    raw = evaluation.get("checklist_review")
    if not isinstance(raw, dict):
        return None
    updates: List[Dict[str, Any]] = []
    for entry in raw.get("items") or []:
        if not isinstance(entry, dict) or len(updates) >= MAX_REVIEW_UPDATES:
            continue
        item = _clip(entry.get("item"), 64)
        status = str(entry.get("status") or "").strip().lower()
        reason = _clip(entry.get("reason"), MAX_REASON_CHARS)
        if not item or status not in UPDATE_STATUSES or not reason:
            continue
        basis = str(entry.get("basis") or "").strip().lower()
        update_entry: Dict[str, Any] = {
            "item": item, "status": status, "reason": reason, "waiting_on": _clip(entry.get("waiting_on"), MAX_REASON_CHARS),
            "basis": basis if basis in ("verified", "inferred") else "",
        }
        proposal = _clean_optional_proposal(entry.get("proposal"))
        if proposal is not None and status == "waiting_user":
            update_entry["proposal"] = proposal
        updates.append(update_entry)
    additions: List[Dict[str, Any]] = []
    for entry in raw.get("new_items") or []:
        if not isinstance(entry, dict) or len(additions) >= MAX_REVIEW_NEW_ITEMS:
            continue
        title = _clip(entry.get("title"), MAX_TITLE_CHARS)
        if not title:
            continue
        status = str(entry.get("status") or "").strip().lower()
        resolved_status = status if status in NEW_ITEM_STATUSES else "pending"
        addition_entry: Dict[str, Any] = {
            "title": title,
            "detail": _clip(entry.get("detail"), MAX_DETAIL_CHARS),
            "status": resolved_status,
            "waiting_on": _clip(entry.get("waiting_on"), MAX_REASON_CHARS),
        }
        proposal = _clean_optional_proposal(entry.get("proposal"))
        if proposal is not None and resolved_status == "waiting_user":
            addition_entry["proposal"] = proposal
        additions.append(addition_entry)
    if not updates and not additions:
        return None
    return {"items": updates, "new_items": additions}


def _match_item(items: List[Dict[str, Any]], token: str) -> Optional[Dict[str, Any]]:
    """The one open-list item whose id equals or starts with the token, or None when there is no unique match."""
    token = strip_item_id_prefix(token)
    if len(token) < MIN_ITEM_PREFIX_CHARS:
        return None
    matches = [item for item in items if str(item["id"]).startswith(token)]
    return matches[0] if len(matches) == 1 else None


async def apply_checklist_review(
    knowledge_service: Any,
    ids: Dict[str, Any],
    review: Dict[str, List[Dict[str, Any]]],
) -> Dict[str, Any]:
    """Apply the verifier's decisions to this chain's checklist and return a summary. Never raises.

    The verifier changes nothing when the user stopped tracking. It skips an item whose latest change was the user's, an item that changed after the verifier read it (a stale revision), and a new item whose title already exists.
    """
    summary: Dict[str, Any] = {"updated": 0, "created": 0, "skipped": []}
    try:
        from .agent_checklist_service import AgentChecklistService

        service = AgentChecklistService(knowledge_service)
        repository = knowledge_service.agent_checklist_repository
        session = await service.session_for_context(ids, create=bool(review.get("new_items")))
        if session is None:
            summary["skipped"].append("no checklist for this chain")
            return summary
        snapshot = await service.snapshot(session["id"])
        if snapshot["closed_at"]:
            summary["skipped"].append("tracking was stopped by the user")
            return summary
        items = snapshot["items"]
        agent_task_id = ids.get("agent_task_id")
        for entry in review.get("items", []):
            item = _match_item(items, entry["item"])
            if item is None:
                summary["skipped"].append(f"{entry['item']}: no unique open match")
                continue
            if item.get("last_actor") == "user":
                summary["skipped"].append(f"{entry['item']}: last changed by the user")
                continue
            changes: Dict[str, Any] = {"status": entry["status"]}
            if entry["status"] in ("waiting_user", "waiting_external") and entry["waiting_on"]:
                changes["waiting_on"] = entry["waiting_on"]
            inferred = entry["status"] == "done" and entry.get("basis") == "inferred"
            event_prefix = f"{SIGNOFF_EVENT_PREFIX} (inferred)" if inferred else SIGNOFF_EVENT_PREFIX
            result = await repository.update_item(
                session_id=session["id"], item_id=item["id"], changes=changes, expected_revision=item["revision"],
                actor=SIGNOFF_ACTOR, agent_task_id=agent_task_id, event_text=f"{event_prefix}: {entry['reason']}",
                done_basis=("inferred" if inferred else "") if entry["status"] == "done" else None,
            )
            if not result:
                summary["skipped"].append(f"{entry['item']}: item no longer exists")
            elif result.get("conflict"):
                summary["skipped"].append(f"{entry['item']}: changed while the outcome check ran")
            else:
                status_changed = bool(result.get("changed"))
                proposal_attached = False
                if (
                    entry.get("proposal")
                    and entry["status"] == "waiting_user"
                    and checklist_decisions.proposal_state(item) not in ("pending", "staged")
                    and callable(getattr(repository, "set_proposal", None))
                ):
                    try:
                        await repository.set_proposal(
                            session_id=session["id"],
                            item_id=item["id"],
                            proposal=entry["proposal"],
                            agent_task_id=agent_task_id,
                        )
                        proposal_attached = True
                    except Exception:
                        logger.warning("Could not attach verifier proposal to item %s", str(item["id"])[:8], exc_info=True)
                if status_changed or proposal_attached:
                    summary["updated"] += 1
                    decision_logger.info(
                        "Checklist item %s set to %s%s%s: %s",
                        str(item["id"])[:8],
                        entry["status"],
                        " (inferred)" if inferred else "",
                        " (proposal attached)" if proposal_attached else "",
                        entry["reason"],
                    )
        known_titles = {" ".join(str(item["title"]).split()).lower() for item in items}
        for entry in review.get("new_items", []):
            if entry["title"].lower() in known_titles:
                summary["skipped"].append(f"{entry['title']}: already on the checklist")
                continue
            result = await repository.add_item(
                session_id=session["id"], title=entry["title"], origin="agent", detail=entry["detail"], status=entry["status"],
                waiting_on=entry["waiting_on"] if entry["status"] in ("waiting_user", "waiting_external") else "",
                actor=SIGNOFF_ACTOR, agent_task_id=agent_task_id,
            )
            if result.get("rejected"):
                summary["skipped"].append(f"new items stopped: {result['rejected']}")
                break
            if result.get("created"):
                summary["created"] += 1
                known_titles.add(entry["title"].lower())
                created_item = result.get("item")
                if (
                    entry.get("proposal")
                    and entry["status"] == "waiting_user"
                    and isinstance(created_item, dict)
                    and created_item.get("id")
                    and callable(getattr(repository, "set_proposal", None))
                ):
                    try:
                        await repository.set_proposal(
                            session_id=session["id"],
                            item_id=created_item["id"],
                            proposal=entry["proposal"],
                            agent_task_id=agent_task_id,
                        )
                    except Exception:
                        logger.warning("Could not attach verifier proposal to new item %s", str(created_item["id"])[:8], exc_info=True)
        decision_logger.info("Checklist sign-off for %s: %s", agent_task_id, summary)
        if summary["updated"] or summary["created"]:
            await service.publish(session["id"], ids)
    except Exception:
        logger.warning("Applying the outcome verifier's checklist decisions failed", exc_info=True)
        summary["skipped"].append("the checklist could not be updated")
    return summary
