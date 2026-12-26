"""Per-chain agent checklist orchestration: session resolution, model-facing operations, prompt block, and live updates."""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_decisions import (
    CLOSED_ITEM_STATUSES,
    agent_proposal_gaps,
    answer_summary,
    has_unacted_submitted_decision,
    normalize_proposal,
    proposal_state,
    submitted_decision,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_records import (
    MAX_NOTES_CHARS,
    normalize_status,
)

from .agent_checklist_ids import strip_item_id_prefix
from .agent_checklist_notes_grounding import grounding_error, receipt_exists, ungrounded_claims
from .agent_checklist_prompt import (
    LEDGER_HINT_MIN_ITEMS,
    SHORT_ID_CHARS,
    build_checklist_prompt_section,
    build_ledger_hint,
    short_id,
)
from .agent_work_ledger_service import AgentWorkLedgerService

logger = logging.getLogger(__name__)

CHECKLIST_UPDATED_EVENT = "agent_checklist_updated"
MODEL_LIST_BRIEF_DEFAULT = 40
MODEL_LIST_BRIEF_MAX = 50
MODEL_LIST_FULL_DEFAULT = 10
MODEL_LIST_FULL_MAX = 20
MODEL_ADD_BATCH_LIMIT = 25
MODEL_UPDATE_BATCH_LIMIT = 25
BRIEF_TITLE_CLIP_CHARS = 160
BRIEF_WAITING_CLIP_CHARS = 80
BRIEF_DECISION_CLIP_CHARS = 160
_RECENT_TURNS_WINDOW = 2
_BATCH_ENTRY_FIELDS = frozenset({"title", "detail", "status", "required", "note", "waiting_on", "recheck_at", "refs", "proposal"})
_UPDATE_CHANGE_FIELDS = ("title", "detail", "status", "required", "note", "waiting_on", "recheck_at")
_UPDATE_ENTRY_FIELDS = frozenset({"item", "event_text", "ref", "proposal", *_UPDATE_CHANGE_FIELDS})
MIN_ITEM_PREFIX_CHARS = 6
NOTES_NEAR_LIMIT_SHARE = 0.8
MAX_REQUIRED_SCAN = 500
CHECKLIST_GOAL_FALLBACK = "Agent task checklist"
_CHECKLIST_WRITE_ACTOR = "agent"


class ChecklistError(ValueError):
    """A checklist request the caller can correct, with a message safe to show the model or the user."""


def item_for_model(item: Dict[str, Any]) -> Dict[str, Any]:
    """A compact view of one item: short id, no step logs, references reduced to what the model can act on."""
    view: Dict[str, Any] = {
        "id": short_id(item["id"]),
        "title": item["title"],
        "status": item["status"],
        "required": item["required"],
    }
    for key in ("detail", "note", "waiting_on", "recheck_at", "done_basis"):
        if item.get(key):
            view[key] = item[key]
    state = proposal_state(item)
    if state:
        view["proposal_state"] = state
        view["proposal_prompt"] = item["proposal"].get("prompt", "")
    decision = submitted_decision(item)
    if decision is not None:
        answer = decision.get("answer") or {}
        decision_view: Dict[str, Any] = {
            "state": "submitted",
            "selected": list(answer.get("selected") or []),
            "text": str(answer.get("text") or ""),
            "submitted_at": str(decision.get("submitted_at") or ""),
            "acted": not has_unacted_submitted_decision(item),
        }
        if decision.get("acted_at"):
            decision_view["acted_at"] = str(decision["acted_at"])
        view["decision"] = decision_view
    if item.get("refs"):
        view["refs"] = [
            {key: ref[key] for key in ("role", "ref_kind", "source_system", "external_id", "label") if ref.get(key)}
            for ref in item["refs"]
        ]
    return view


def _clip_line(text: Any, limit: int) -> str:
    value = " ".join(str(text or "").split())
    return value if len(value) <= limit else value[: limit - 1].rstrip() + "…"


def brief_item_for_model(item: Dict[str, Any]) -> Dict[str, Any]:
    """The smallest useful view of one item for paging through a long list: ``get`` returns the rest."""
    view: Dict[str, Any] = {
        "id": short_id(item["id"]),
        "title": _clip_line(item["title"], BRIEF_TITLE_CLIP_CHARS),
        "status": item["status"],
        "required": item["required"],
    }
    if item.get("waiting_on"):
        view["waiting_on"] = _clip_line(item["waiting_on"], BRIEF_WAITING_CLIP_CHARS)
    if item.get("recheck_at"):
        view["recheck_at"] = item["recheck_at"]
    state = proposal_state(item)
    if state:
        view["proposal_state"] = state
    if has_unacted_submitted_decision(item):
        decision = submitted_decision(item)
        view["unacted_decision"] = True
        summary = answer_summary((decision or {}).get("answer") or {})
        if summary:
            view["decision_summary"] = _clip_line(summary, BRIEF_DECISION_CLIP_CHARS)
    if item.get("detail") or item.get("note"):
        view["has_detail"] = True
    return view


class AgentChecklistService:
    """Everything that touches the checklist on behalf of a running agent or the UI routes."""

    def __init__(self, knowledge_service: Any, *, require_proposal_fields: bool = False) -> None:
        # The agent's own checklist tool turns this on, so a card the agent raises says why only the user can decide it and commits to a recommendation. The routes, the sign-off, and code that writes proposals directly leave it off.
        self._require_proposal_fields = require_proposal_fields
        self._knowledge_service = knowledge_service
        self._items = knowledge_service.agent_checklist_repository
        self._notes = knowledge_service.agent_checklist_notes_repository
        self._sessions = knowledge_service.agent_work_session_repository
        self._ledger = AgentWorkLedgerService(knowledge_service)

    async def session_for_root(self, root_task_id: str, *, create: bool, goal: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """The work session of a chain root. Reads never create one; writes create it on demand."""
        if not root_task_id:
            return None
        if not create:
            return await self._sessions.get_latest_session_for_root(root_task_id)
        return await self._sessions.get_or_create_root_session(
            root_task_id=root_task_id,
            goal=goal or CHECKLIST_GOAL_FALLBACK,
            collection_type="agent_work",
        )

    async def session_for_context(self, context: Optional[Dict[str, Any]], *, create: bool) -> Optional[Dict[str, Any]]:
        root_task_id = AgentWorkLedgerService.root_task_id(context)
        if not root_task_id:
            return None
        goal = str((context or {}).get("user_agent_task") or "")[:200] or None
        session = await self.session_for_root(str(root_task_id), create=create, goal=goal)
        return session

    async def snapshot(self, session_id: str, *, include_archived: bool = False) -> Dict[str, Any]:
        items = await self._items.list_items(session_id, include_archived=include_archived)
        state = await self._items.get_state(session_id)
        notes = await self._notes.get_notes(session_id)
        last_actors = await self._items.last_actor_by_item(session_id)
        for item in items:
            item["last_actor"] = last_actors.get(item["id"])
        return {"session_id": session_id, "items": items, "counts": state["counts"], "closed_at": state["closed_at"], "notes": notes}

    async def prompt_section(self, context: Optional[Dict[str, Any]], *, prompt_budget_tokens: Optional[int]) -> str:
        """The bounded block for this turn. Any failure yields no block, because a prompt must never fail on its own bookkeeping."""
        try:
            session = await self.session_for_context(context, create=False)
            if session is None:
                return ""
            snapshot = await self.snapshot(session["id"])
            recent_task_ids, prior_turn_count = await self._recent_chain_window(context)
            section = build_checklist_prompt_section(
                snapshot["items"], snapshot["counts"], snapshot["notes"],
                prompt_budget_tokens=prompt_budget_tokens, closed=bool(snapshot["closed_at"]),
                recent_task_ids=recent_task_ids, prior_turn_count=prior_turn_count,
            )
            if not section and not snapshot["counts"]["total"]:
                section = await self._ledger_hint(session["id"])
            return f"\n{section}" if section else ""
        except Exception:
            logger.warning("Could not build the checklist prompt block", exc_info=True)
            return ""

    async def _recent_chain_window(self, context: Optional[Dict[str, Any]]) -> tuple[List[str], int]:
        """Return (recent_task_ids, prior_turn_count) for detecting quiet open items across multi-turn chains."""
        root_task_id = AgentWorkLedgerService.root_task_id(context)
        if not root_task_id or not callable(getattr(self._items, "chain_task_ids", None)):
            return [], 0
        try:
            chain_ids = await self._items.chain_task_ids(str(root_task_id))
        except Exception:
            return [], 0
        current_task_id = str((context or {}).get("agent_task_id") or "").strip()
        prior_ids = [task_id for task_id in chain_ids if task_id != current_task_id]
        recent = list(prior_ids[-_RECENT_TURNS_WINDOW:])
        if current_task_id:
            recent.append(current_task_id)
        return recent, len(prior_ids)

    async def _ledger_hint(self, session_id: str) -> str:
        """A nudge when the chain's coverage ledger holds records but the checklist is empty. It is read at turn start, so it covers the second and later turns of a chain."""
        records = await self._knowledge_service.agent_work_item_repository.get_items(
            session_id=session_id, limit=LEDGER_HINT_MIN_ITEMS,
        )
        return build_ledger_hint() if len(records) >= LEDGER_HINT_MIN_ITEMS else ""

    async def records_without_checklist(self, context: Optional[Dict[str, Any]]) -> bool:
        """True when the chain's coverage ledger holds a set of records and the checklist has no items. Never creates a session and never raises."""
        try:
            session = await self.session_for_context(context, create=False)
            if not session:
                return False
            state = await self._items.get_state(session["id"])
            if state["counts"]["total"]:
                return False
            records = await self._knowledge_service.agent_work_item_repository.get_items(
                session_id=session["id"], limit=LEDGER_HINT_MIN_ITEMS,
            )
            return len(records) >= LEDGER_HINT_MIN_ITEMS
        except Exception:
            logger.warning("Could not compare the coverage ledger with the checklist", exc_info=True)
            return False

    async def resolve_item(self, session_id: str, reference: str, *, candidates: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
        """Find an item by full id or by an unambiguous id prefix of at least six characters.

        ``candidates`` is the session's items already loaded, so a batch resolves every reference without reading the whole list again.
        """
        wanted = strip_item_id_prefix(reference)
        if not wanted:
            raise ChecklistError("item is required: pass the id shown in the checklist")
        if candidates is None:
            exact = await self._items.get_item(session_id, wanted)
        else:
            exact = next((candidate for candidate in candidates if candidate["id"] == wanted), None)
        if exact:
            return exact
        if len(wanted) >= MIN_ITEM_PREFIX_CHARS:
            pool = candidates if candidates is not None else await self._items.list_items(session_id, include_archived=True)
            matches = [item for item in pool if item["id"].startswith(wanted)]
            if len(matches) == 1:
                return matches[0]
            if len(matches) > 1:
                raise ChecklistError(f"The id '{wanted}' matches {len(matches)} items. Use more characters of the id.")
        raise ChecklistError(f"No checklist item matches '{wanted}'. Use checklist list to see current ids.")

    async def publish(self, session_id: str, context_or_ids: Dict[str, Any]) -> None:
        """Tell connected windows that a checklist changed, so they refetch. Never raises."""
        try:
            from api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster import (
                AgentTaskEventBroadcaster,
            )

            state = await self._items.get_state(session_id)
            await AgentTaskEventBroadcaster().broadcast({
                "event_type": CHECKLIST_UPDATED_EVENT,
                "root_task_id": context_or_ids.get("root_task_id"),
                "agent_task_id": context_or_ids.get("agent_task_id"),
                "counts": state["counts"],
                "closed_at": state["closed_at"],
            })
        except Exception:
            logger.debug("Checklist update broadcast failed", exc_info=True)

    def _ids(self, context: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        root = AgentWorkLedgerService.root_task_id(context)
        return {"root_task_id": root, "agent_task_id": (context or {}).get("agent_task_id")}

    async def _write_session(self, context: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        session = await self.session_for_context(context, create=True)
        if session is None:
            raise ChecklistError("The checklist needs a running task. There is none in this context.")
        return session

    async def model_list(
        self,
        context: Optional[Dict[str, Any]],
        *,
        include_closed: bool = False,
        status: Optional[str] = None,
        query: Optional[str] = None,
        required: Optional[bool] = None,
        has_proposal: Optional[bool] = None,
        offset: Any = 0,
        limit: Any = None,
        view: Optional[str] = None,
    ) -> Dict[str, Any]:
        """One page of the checklist. Every filter narrows the same ordered list, and ``next_offset`` continues it."""
        chosen_view = (view or "brief").strip().lower()
        if chosen_view not in ("brief", "full"):
            raise ChecklistError("view must be brief or full")
        try:
            start = max(0, int(offset or 0))
            default_limit, max_limit = (MODEL_LIST_FULL_DEFAULT, MODEL_LIST_FULL_MAX) if chosen_view == "full" else (MODEL_LIST_BRIEF_DEFAULT, MODEL_LIST_BRIEF_MAX)
            page_size = max(1, min(int(limit), max_limit)) if limit not in (None, "") else default_limit
        except (TypeError, ValueError):
            raise ChecklistError("offset and limit must be whole numbers")
        requested = [part for part in str(status or "").replace(",", " ").split() if part]
        statuses = [normalize_status(part) for part in requested] or (None if include_closed else ["pending", "in_progress", "waiting_external", "waiting_user"])
        session = await self.session_for_context(context, create=False)
        if session is None:
            return {"success": True, "items": [], "counts": {"total": 0, "done": 0}, "total": 0, "offset": 0, "returned": 0, "has_more": False, "message": "The checklist is empty."}
        page = await self._items.page_items(
            session["id"], statuses=statuses, query=(query or "").strip() or None, required=required, has_proposal=has_proposal, offset=start, limit=page_size,
        )
        state = await self._items.get_state(session["id"])
        render = item_for_model if chosen_view == "full" else brief_item_for_model
        items = page["items"]
        next_offset = start + len(items)
        payload: Dict[str, Any] = {
            "success": True, "items": [render(item) for item in items], "counts": state["counts"],
            "total": page["total"], "offset": start, "returned": len(items), "has_more": next_offset < page["total"],
        }
        if payload["has_more"]:
            payload["next_offset"] = next_offset
            payload["hint"] = f"{page['total'] - next_offset} more match. Call list again with offset={next_offset} for the next page."
        return payload

    async def model_get(self, context: Optional[Dict[str, Any]], *, item: str) -> Dict[str, Any]:
        """The full view of one item: detail, note, references, and proposal state."""
        session = await self.session_for_context(context, create=False)
        if session is None:
            raise ChecklistError("The checklist is empty. Use checklist list to see current ids.")
        return {"success": True, "item": item_for_model(await self.resolve_item(session["id"], item))}

    def _check_proposal(self, proposal: Any, status: Any = None) -> None:
        """Reject a bad proposal before anything is written, so a failed add never leaves a half-made item."""
        if status in CLOSED_ITEM_STATUSES:
            raise ChecklistError("A proposal needs an open item; do not combine it with status done or dropped.")
        normalized = normalize_proposal(proposal)
        if self._require_proposal_fields:
            gaps = agent_proposal_gaps(normalized)
            if gaps:
                raise ChecklistError("This proposal is not ready to show the user. Add " + " Also add ".join(gaps))

    async def _attach_proposal(self, session_id: str, ids: Dict[str, Any], item: Dict[str, Any], proposal: Any) -> Dict[str, Any]:
        updated = await self._items.set_proposal(session_id=session_id, item_id=item["id"], proposal=proposal, agent_task_id=ids["agent_task_id"])
        return updated or item

    async def model_add(self, context: Optional[Dict[str, Any]], *, proposal: Any = None, **fields: Any) -> Dict[str, Any]:
        if proposal is not None:
            self._check_proposal(proposal, fields.get("status"))
        session = await self._write_session(context)
        ids = self._ids(context)
        result = await self._items.add_item(
            session_id=session["id"], origin="agent", actor=_CHECKLIST_WRITE_ACTOR, agent_task_id=ids["agent_task_id"], **fields,
        )
        if result.get("rejected"):
            return {"success": False, "error": result["rejected"]}
        if result.get("duplicate"):
            existing = result["item"]
            if proposal is not None and existing["status"] not in CLOSED_ITEM_STATUSES:
                existing = await self._attach_proposal(session["id"], ids, existing, proposal)
                await self.publish(session["id"], ids)
                return {"success": True, "created": False, "message": "An item with that reference already exists; the proposal was attached to it.", "item": item_for_model(existing)}
            return {"success": True, "created": False, "message": "An item with that reference already exists; update it instead.", "item": item_for_model(existing)}
        created = result["item"]
        if proposal is not None:
            created = await self._attach_proposal(session["id"], ids, created, proposal)
        await self.publish(session["id"], ids)
        return {"success": True, "created": True, "item": item_for_model(created)}

    async def model_add_many(self, context: Optional[Dict[str, Any]], entries: List[Any]) -> Dict[str, Any]:
        """Add several items in one call. A bad entry is reported and the rest are still added; the live update is published once."""
        if not entries:
            raise ValueError("items needs at least one entry")
        if len(entries) > MODEL_ADD_BATCH_LIMIT:
            raise ValueError(f"items holds at most {MODEL_ADD_BATCH_LIMIT} entries per call; add the rest in another call")
        session = await self._write_session(context)
        ids = self._ids(context)
        created: List[Dict[str, Any]] = []
        already_tracked: List[Dict[str, Any]] = []
        errors: List[str] = []
        touched = False
        for position, entry in enumerate(entries, start=1):
            if not isinstance(entry, dict):
                errors.append(f"items[{position}] is not an object with a title")
                continue
            fields = {key: value for key, value in entry.items() if key in _BATCH_ENTRY_FIELDS and value is not None}
            title = fields.pop("title", "")
            proposal = fields.pop("proposal", None)
            try:
                if proposal is not None:
                    self._check_proposal(proposal, fields.get("status"))
                result = await self._items.add_item(
                    session_id=session["id"], title=title, origin="agent", actor=_CHECKLIST_WRITE_ACTOR,
                    agent_task_id=ids["agent_task_id"], **fields,
                )
            except ValueError as error:
                errors.append(f"items[{position}]: {error}")
                continue
            if result.get("rejected"):
                errors.append(f"items[{position}] and after were not added: {result['rejected']}")
                break
            item_view = result["item"]
            if proposal is not None and (not result.get("duplicate") or item_view["status"] not in CLOSED_ITEM_STATUSES):
                item_view = await self._attach_proposal(session["id"], ids, item_view, proposal)
                attached = True
            else:
                attached = False
            if result.get("duplicate"):
                already_tracked.append(item_for_model(item_view))
            else:
                created.append(item_for_model(item_view))
            if attached:
                touched = True
        if created or touched:
            await self.publish(session["id"], ids)
        payload: Dict[str, Any] = {"success": bool(created or already_tracked), "created": len(created), "items": created}
        if already_tracked:
            payload["already_tracked"] = already_tracked
        if errors:
            payload["errors"] = errors
        return payload

    async def model_update(
        self,
        context: Optional[Dict[str, Any]],
        *,
        item: str,
        changes: Dict[str, Any],
        ref: Optional[Dict[str, Any]] = None,
        event_text: str = "",
        proposal: Any = None,
    ) -> Dict[str, Any]:
        if proposal is not None:
            self._check_proposal(proposal, (changes or {}).get("status"))
        session = await self._write_session(context)
        ids = self._ids(context)
        updated = await self._apply_update(session, ids, item=item, changes=changes, ref=ref, event_text=event_text, proposal=proposal)
        await self.publish(session["id"], ids)
        return {"success": True, "item": item_for_model(updated)}

    async def _apply_update(
        self,
        session: Dict[str, Any],
        ids: Dict[str, Any],
        *,
        item: str,
        changes: Dict[str, Any],
        ref: Optional[Dict[str, Any]] = None,
        event_text: str = "",
        proposal: Any = None,
        candidates: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        """Write one item's changes, reference, and proposal without publishing, so a batch can publish once."""
        if proposal is not None:
            self._check_proposal(proposal, (changes or {}).get("status"))
        target = await self.resolve_item(session["id"], item, candidates=candidates)
        updated: Optional[Dict[str, Any]] = target
        if changes:
            result = await self._items.update_item(
                session_id=session["id"], item_id=target["id"], changes=changes, actor=_CHECKLIST_WRITE_ACTOR,
                agent_task_id=ids["agent_task_id"], event_text=event_text,
            )
            updated = (result or {}).get("item") or target
        if ref:
            updated = await self._items.add_ref(
                session_id=session["id"], item_id=target["id"], ref=ref, added_by=_CHECKLIST_WRITE_ACTOR, agent_task_id=ids["agent_task_id"],
            ) or updated
        if proposal is not None:
            updated = await self._attach_proposal(session["id"], ids, updated, proposal)
        return updated

    async def model_update_many(self, context: Optional[Dict[str, Any]], entries: List[Any]) -> Dict[str, Any]:
        """Update several items in one call. A bad entry is reported and the rest are still applied; the live update is published once."""
        if not entries:
            raise ValueError("updates needs at least one entry")
        if len(entries) > MODEL_UPDATE_BATCH_LIMIT:
            raise ValueError(f"updates holds at most {MODEL_UPDATE_BATCH_LIMIT} entries per call; send the rest in another call")
        session = await self._write_session(context)
        ids = self._ids(context)
        candidates = await self._items.list_items(session["id"], include_archived=True)
        updated_views: List[Dict[str, Any]] = []
        errors: List[str] = []
        for position, entry in enumerate(entries):
            try:
                if not isinstance(entry, dict):
                    raise ChecklistError("each entry must be an object with item and the fields to change")
                unknown = sorted(set(entry) - _UPDATE_ENTRY_FIELDS)
                if unknown:
                    raise ChecklistError(f"unknown fields: {', '.join(str(name) for name in unknown)}")
                changes = {name: entry[name] for name in _UPDATE_CHANGE_FIELDS if entry.get(name) is not None}
                ref, proposal = entry.get("ref"), entry.get("proposal")
                if not changes and not ref and proposal is None:
                    raise ChecklistError("needs at least one field to change, a ref to attach, or a proposal")
                updated = await self._apply_update(
                    session, ids, item=str(entry.get("item") or ""), changes=changes, ref=ref,
                    event_text=str(entry.get("event_text") or ""), proposal=proposal, candidates=candidates,
                )
            except ValueError as error:
                errors.append(f"updates[{position}]: {error}")
                continue
            updated_views.append(brief_item_for_model(updated))
        if updated_views:
            await self.publish(session["id"], ids)
        payload: Dict[str, Any] = {"success": bool(updated_views), "updated": len(updated_views), "items": updated_views}
        if errors:
            payload["errors"] = errors
        return payload

    async def model_find(self, context: Optional[Dict[str, Any]], **criteria: Any) -> Dict[str, Any]:
        session = await self.session_for_context(context, create=False)
        if session is None:
            return {"success": True, "items": []}
        found = await self._items.find_items(session["id"], **criteria)
        return {"success": True, "items": [item_for_model(item) for item in found]}

    async def open_required_items(self, context: Optional[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Required items of this chain that are not done or dropped, in list order. Reads never create a session."""
        session = await self.session_for_context(context, create=False)
        if session is None:
            return []
        state = await self._items.get_state(session["id"])
        if not state["counts"]["required_open"]:
            return []
        open_items = await self._items.list_items(
            session["id"], statuses=["pending", "in_progress", "waiting_external", "waiting_user"], limit=MAX_REQUIRED_SCAN,
        )
        return [item for item in open_items if item["required"]]

    async def waiting_user_without_proposal(self, context: Optional[Dict[str, Any]], *, limit: int = 10) -> List[Dict[str, Any]]:
        """Open waiting_user items that currently have no proposal attached. Reads never create a session and never raise."""
        try:
            session = await self.session_for_context(context, create=False)
            if session is None:
                return []
            waiting = await self._items.list_items(session["id"], statuses=["waiting_user"], limit=MAX_REQUIRED_SCAN)
            return [item for item in waiting if not proposal_state(item)][:limit]
        except Exception:
            logger.warning("Could not read waiting_user items for handoff review", exc_info=True)
            return []

    async def model_notes(
        self,
        context: Optional[Dict[str, Any]],
        *,
        action: str,
        text: Optional[str] = None,
        find: Optional[str] = None,
        replace: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Read, append to, or edit the chain's working notes. Text that claims tool outcomes the chain never produced is refused."""
        normalized = (action or "").strip().lower()
        if normalized == "read":
            session = await self.session_for_context(context, create=False)
            notes = await self._notes.get_notes(session["id"]) if session else {"content": "", "revision": 0}
            return {"success": True, **self._notes_summary(notes), "content": notes["content"]}
        if normalized not in ("append", "edit"):
            raise ChecklistError(f"Unknown action '{action}'. Use read, append, or edit.")
        if normalized == "append" and not str(text or "").strip():
            raise ChecklistError("text is required for append")
        if normalized == "edit" and not find:
            raise ChecklistError("find is required for edit: copy the exact text to replace from a read")
        session = await self._write_session(context)
        added = text if normalized == "append" else replace
        missing = await ungrounded_claims(
            str(added or ""), lambda service, method: receipt_exists(self._knowledge_service, session["id"], service, method),
        )
        if missing:
            return {"success": False, "error": grounding_error(missing)}
        if normalized == "append":
            result = await self._notes.append_notes(session["id"], str(text), actor=_CHECKLIST_WRITE_ACTOR)
        else:
            result = await self._notes.edit_notes(session["id"], str(find), str(replace or ""), actor=_CHECKLIST_WRITE_ACTOR)
        if not result.get("ok"):
            current = result.get("current") or {"content": "", "revision": 0}
            return {"success": False, "error": result.get("error", "The notes could not be changed."), **self._notes_summary(current)}
        if result.get("changed"):
            await self.publish(session["id"], self._ids(context))
        return {"success": True, "changed": bool(result.get("changed")), **self._notes_summary(result["notes"])}

    @staticmethod
    def _notes_summary(notes: Dict[str, Any]) -> Dict[str, Any]:
        used = len(notes.get("content") or "")
        summary: Dict[str, Any] = {"revision": notes.get("revision", 0), "characters_used": used, "limit": MAX_NOTES_CHARS}
        if used >= MAX_NOTES_CHARS * NOTES_NEAR_LIMIT_SHARE:
            summary["hint"] = "The notes are close to the limit. Condense them with an edit: they hold the current state, not a history."
        return summary

    async def carry_over(
        self,
        *,
        from_root_task_id: str,
        to_root_task_id: str,
        goal: Optional[str] = None,
        agent_task_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Seed a new chain with the open and waiting items (and the notes) of an earlier chain. Done and dropped items stay behind."""
        source = await self.session_for_root(from_root_task_id, create=False)
        if source is None or from_root_task_id == to_root_task_id:
            return {"copied": 0, "notes_carried": False}
        source_notes = await self._notes.get_notes(source["id"])
        source_items = await self._items.list_items(source["id"], statuses=["pending", "in_progress", "waiting_external", "waiting_user"], limit=1)
        if not source_items and not source_notes["content"]:
            return {"copied": 0, "notes_carried": False}
        target = await self.session_for_root(to_root_task_id, create=True, goal=goal)
        copied = await self._items.copy_carryable_items(
            from_session_id=source["id"], to_session_id=target["id"], agent_task_id=agent_task_id,
        )
        notes_carried = False
        if source_notes["content"] and not (await self._notes.get_notes(target["id"]))["content"]:
            written = await self._notes.set_notes(
                target["id"], source_notes["content"], actor="system", carried_from_task_id=from_root_task_id,
            )
            notes_carried = bool(written.get("ok") and written.get("changed"))
        if copied or notes_carried:
            await self.publish(target["id"], {"root_task_id": to_root_task_id, "agent_task_id": agent_task_id})
        return {"copied": copied, "notes_carried": notes_carried}

    async def step_log(self, session_id: str, item_id: str) -> List[Dict[str, Any]]:
        return await self._items.list_events(session_id, item_id)


__all__ = ["AgentChecklistService", "ChecklistError", "SHORT_ID_CHARS", "item_for_model"]
