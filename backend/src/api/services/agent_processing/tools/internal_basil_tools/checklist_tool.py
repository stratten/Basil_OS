"""Agent tool for the task's durable checklist."""

from __future__ import annotations

import json
import logging
from typing import Any, Dict, List, Literal, Optional

from langchain_core.tools import StructuredTool
from pydantic import BaseModel, Field

from api.core.models.reasoning.model_runtime_profile import select_description_for_profile

logger = logging.getLogger(__name__)

SLIM_DESCRIPTION = (
    "This task's durable checklist of what still needs to happen; it survives follow-ups and is shown to the user. "
    "An item is an outcome (a reply sent, a decision made, a problem resolved), never your own action such as reading or drafting. "
    "A title names that outcome in one short phrase, ideally under 60 characters, like \"Avigail Soroka: confirm a time for tomorrow\"; it never carries progress or status (done, drafted, spec written), several outcomes joined by semicolons, or a list of open questions. Put progress in note, who or what you wait on in waiting_on, and specifics in detail; split an item that has grown several outcomes into separate items. "
    "Item ids are for tool calls only; when you tell the user about an item, name it by its title and never show its id. "
    "Add outcomes the request states or implies and those your findings reveal, set status (pending, in_progress, waiting_external, waiting_user, done, dropped) as they move, and mark done only when the outcome has really happened; a proposal or draft leaves the item open, and waiting_user is only for a decision or information you have asked the user for. "
    "The list is for what you or the user still have to do, not a ledger of other people's replies: once your own step is done (reply sent, availability offered, draft sent, thread archived) mark the item done, and add a new item only when their reply arrives and needs something from you or the user; waiting_external is only for a follow-up you promised, with recheck_at at that date. "
    "Actions: list (one page at a time, with filters query, status, required, has_proposal and paging offset and limit; has_more and next_offset continue it, view full adds details and submitted user decisions), get (one item in full by id, including any submitted user decision), add, update (item = id from the checklist; updates changes up to 25 items in one call), find (by external_id or text). A long list is worked page by page, never assumed to be fully shown; while working on a multi-turn task, call list to check any unacted user decisions (including after an interrupted turn), positively verify whether quiet open items are already done, and when scope shifts rewrite a stale title to the current outcome (never append status to it) and update its details. "
    "Attach refs (ref_kind, external_id, label) for the email thread, request, or deployment an item concerns. When you review or act on a set of records (for example several emails), add one item per record for the outcome it needs as soon as you have the set (one batch item only if more than about 10), all in one call with items, and keep each item open until its outcome happens, using waiting_user only for an item where you have asked the user to decide or supply something. "
    "When a waiting_user item in the current focus needs a concrete decision, approval, choice, or draft review (send this reply, archive this thread, pick an option), prefer attaching a proposal (prompt, input_type yes_no, selection, choice or text, options, allow_multiple, suggested, why_user_decides, details_markdown holding the exact draft or evidence) on add or update instead of leaving it in prose only; every proposal needs why_user_decides (one sentence on why only the user can decide it) and a suggested answer you stand behind, and a step the user's messages already authorized that you can take yourself needs no proposal; omit proposal when the user simply needs to take an open-ended action outside the app (such as making a phone call). Leave unrelated or parked waiting_user items from earlier workstreams untouched unless the user returns to them. Before creating a proposal or keeping a waiting_user item that asks for factual information (even if an older item's title asks for it), inspect what available tools can determine now (local machine specs, files, configs, git state, connected services) and put verified facts in details_markdown and suggested instead of asking the user to type them. The user answers proposals from the task's Decisions view and you receive the answers as a message, so do not stop to wait for them and keep working on other items."
)

_FULL_DESCRIPTION = """Manage this task's checklist: a durable, user-visible list of what still needs to happen as a result of the request and of what you or the user find along the way. It survives follow-up turns and scheduled runs. It is not a log of your own steps: an item is an outcome that still has to occur (a reply sent, a decision made, a problem resolved), never an action of yours such as reading, searching, drafting, or proposing.

An item's title names that outcome in one short phrase, ideally under 60 characters, such as "Avigail Soroka: confirm a time for tomorrow". The user reads the title as the heading of the item in the checklist and on its decision card, so it never carries progress or status (done, drafted, spec written), several outcomes joined by semicolons, or a list of open questions. Put progress in note, who or what you are waiting on in waiting_on, and specifics in detail. When an item has grown several outcomes, split it into separate items. When scope shifts, rewrite the title to the current outcome instead of adding to it.

Use it when the request states or implies outcomes to be reached, when your findings or the user's replies reveal more (for example a referral you did not know was needed), when you have promised a follow-up on a date, or when the user must decide something. Do not use it for a single quick action.

Keep it current: add outcomes as you learn of them, set the status as they move, and keep an item open until the outcome has really happened. A proposal, draft, or recommendation does not complete an item and leaves it open. Mark done only when the outcome is complete, such as the reply sent, the decision made, or the user saying nothing is needed, and add a new item when finishing one reveals more for you or the user to do. The status waiting_user means you have asked the user for a specific decision, approval, or piece of information and cannot continue without it; set waiting_on to say what you asked. Use pending or in_progress for anything whose next step is yours, even when a later approval will be needed. Mark an item dropped when it no longer applies.

The checklist is for what you or the user still have to do or decide. It is not a ledger of what other people owe: waiting for someone to reply is not an item. Once your own step is complete (the reply or draft is sent, the availability is offered, the thread is archived, the request is delegated and confirmed received), mark the item done, even though you expect an answer. When their reply arrives and it needs something from you or the user, add a new item for that at that point, not before. The one exception is a follow-up you actually committed to, for example telling them you will check back on Monday if you do not hear: keep that as an item with the status waiting_external and recheck_at set to that date, and mark it done when the date passes and you have checked or when they answer. Never use waiting_external for an ordinary reply you are only hoping for.

Items can carry references to the things they concern, for example a Gmail thread, a Speakeasy request, or a Salesforce deployment. Pass refs (a list) when adding, or ref (one) when updating, each with ref_kind, external_id, and optionally source_system, source_scope, label, open_url, and role (origin, delegated_to, produced, or related). Use find with external_id to see whether a thread or request is already tracked before adding it.

When a request reviews or acts on a set of records, such as the five most recent emails or a list of requests, add one item per record for the outcome that record needs (handled, decided, or followed up) as soon as you have the set, with a ref to each thread or record, all in one call with items. Use a single batch item only if the set is larger than about 10. A record is handled when the action happened, the user decided, or the user said nothing is needed, so proposing a reply or a deletion leaves the item open; when your response asks the user to approve or choose, mark it waiting_user with that question in waiting_on. Update each item as its outcome moves.

Actions:
- list: a page of items, in list order, as brief lines (id, status, title, waiting_on, proposal_state, unacted_decision and decision_summary when a submitted user answer has not yet been acted on, and has_detail when there is more to read). Open items by default (include_closed for done and dropped items too). Filters, all combinable: status (one or several separated by commas), query (every word must appear in the title, detail, note, or waiting_on), required (true or false), has_proposal (true or false). Paging: limit (up to 50 brief lines, default 40) and offset; the reply gives total (all matches), has_more, and next_offset, so pass next_offset as offset to continue. view=full returns every field including any submitted user decision (selected, text, submitted_at, acted), at most 20 items per page. The counts in the reply cover the whole checklist. A long checklist is never fully shown by one call, so read each page until has_more is false before concluding that something is missing. While working on a multi-turn task, call list to check for unacted user decisions (including after an interrupted turn), positively verify whether quiet open items are already done, and when scope shifts rewrite a stale title to the current outcome (never append status to it) and update its details.
- get: one item in full (detail, note, references, proposal state, and any submitted user decision with selected, text, submitted_at, and acted), by item id.
- add: create an item. title is required; required=true makes the item block a clean finish. To add several at once, pass items (a list of entries, each with title and optionally detail, status, waiting_on, required, refs) instead of title; one call adds up to 25.
- update: change an item named by item (the short id shown in the checklist; the id is for tool calls only, so tell the user about an item by its title and never show its id). Pass any of title, detail, status, required, note, waiting_on, recheck_at, plus event_text, a short reason that is kept in the item's step log. To change several items at once, pass updates (a list of entries, each with item and the fields to change, and optionally event_text, ref, proposal) instead of item; one call changes up to 25, a bad entry is reported while the rest still apply, and the reply lists what changed.
- find: look up items by external_id (with optional ref_kind) or by query (every word must appear in the title, detail, note, or waiting_on); returns at most 20 full items. Use list with query and paging when more may match.

Proposals: whenever a waiting_user item in the current user request or active workstream asks the user for a concrete decision, approval, choice, or draft review, prefer passing proposal on add (also inside items entries) or on update rather than leaving the decision only in prose; omit proposal when the item is an open-ended action the user must take outside the app (such as making a phone call) that does not fit a structured decision card. Scope proposals strictly to the current focus: do not promote unrelated or parked waiting_user items from earlier workstreams into Decisions cards unless the user explicitly returns to them. Before creating a proposal or keeping a waiting_user item that asks for factual information (even when an older checklist item title says to ask the user), check whether available tools can determine those facts now (for example local hardware/RAM/disk/GPU, files, configs, git state, or connected services via read-only tools), gather them first, and put the verified facts into details_markdown and suggested instead of asking the user to supply them. A proposal is an object with prompt (the question, required), input_type (yes_no, selection or choice to pick from options, or text), options (2 to 12 short labels, for selection and choice), allow_multiple (true lets the user pick several options), suggested (your recommended answer, committed to one choice and required unless input_type is text: {"selected": ["Yes"]} or {"text": "..."}), why_user_decides (required: one sentence on why this is the user's call and not yours, such as that it sends a message to a client, changes production, or spends money; if you cannot write that sentence, take the step yourself and report it), and details_markdown (up to 8000 characters: put the exact draft reply, the evidence, or the diff here so the user can decide without opening anything else). The item becomes waiting_user and the user answers from the task's Decisions view, either at once or together with other decisions. Their answers reach you as a message that names each item, so do not stop to wait for them and carry on with other items. When the answers arrive, check that the situation they refer to still holds before acting, then do what they decided and update the item. A new proposal on the same item replaces the old one, which is how you correct a proposal that went stale. Use proposals for decisions about a specific item; use request_user_input for a question that blocks the whole task, and do not attach a proposal to an item that is done or dropped.
"""


class ChecklistInput(BaseModel):
    """Input schema for the checklist tool."""

    action: Literal["list", "get", "add", "update", "find"] = Field(description="Checklist action.")
    item: Optional[str] = Field(default=None, description="Item id (as shown in the checklist) for update.")
    title: Optional[str] = Field(default=None, description="Item title for add, or a new title for update.")
    detail: Optional[str] = Field(default=None, description="Longer description of the item.")
    status: Optional[str] = Field(default=None, description="pending, in_progress, waiting_external, waiting_user, done, or dropped.")
    required: Optional[bool] = Field(default=None, description="True when the task is not complete until this item is done or dropped.")
    note: Optional[str] = Field(default=None, description="Short current note about the item.")
    waiting_on: Optional[str] = Field(default=None, description="Who or what the item waits on (for waiting statuses).")
    recheck_at: Optional[str] = Field(default=None, description="ISO time when an external wait should be checked again. Pick the time at about half of how long you expect the wait to last, so a quick result is not left sitting.")
    event_text: Optional[str] = Field(default=None, description="Short reason for this change, kept in the item's step log.")
    refs: Optional[List[Dict[str, Any]]] = Field(default=None, description="References for add: ref_kind, external_id, source_system, source_scope, label, open_url, role.")
    items: Optional[List[Dict[str, Any]]] = Field(default=None, description="For add, several items in one call instead of title: each entry has title (required) and optionally detail, status, required, note, waiting_on, recheck_at, refs, and proposal. At most 25 per call.")
    ref: Optional[Dict[str, Any]] = Field(default=None, description="One reference to attach to the item on update.")
    proposal: Optional[Dict[str, Any]] = Field(default=None, description="Optional decision for the user on add or update: prompt (required), why_user_decides (required: one sentence on why only the user can decide this), suggested (required unless input_type is text: your recommended answer), input_type (yes_no, selection, choice, text), options, allow_multiple, details_markdown. Items entries in a batch add accept it too.")
    external_id: Optional[str] = Field(default=None, description="External id to look up with find.")
    ref_kind: Optional[str] = Field(default=None, description="Reference kind filter for find.")
    query: Optional[str] = Field(default=None, description="Title text to look up with find.")
    include_closed: Optional[bool] = Field(default=False, description="Include done and dropped items in list.")
    updates: Optional[List[Dict[str, Any]]] = Field(default=None, description="For update, several items in one call instead of item: each entry has item (required) and the fields to change (title, detail, status, required, note, waiting_on, recheck_at), plus optionally event_text, ref, proposal. At most 25 per call.")
    offset: Optional[int] = Field(default=0, description="For list, how many matching items to skip; pass next_offset from the previous page.")
    limit: Optional[int] = Field(default=None, description="For list, items per page: up to 50 in the brief view (default 40), up to 20 with view full (default 10).")
    view: Optional[str] = Field(default=None, description="For list, brief (default: id, status, title, waiting_on, proposal_state) or full (every field).")
    has_proposal: Optional[bool] = Field(default=None, description="For list, only items that have (true) or lack (false) a proposal for the user.")


_ADD_FIELDS = ("detail", "status", "required", "note", "waiting_on", "recheck_at")
_UPDATE_FIELDS = ("title", "detail", "status", "required", "note", "waiting_on", "recheck_at")


async def _checklist_impl(
    action: str,
    item: Optional[str] = None,
    title: Optional[str] = None,
    detail: Optional[str] = None,
    status: Optional[str] = None,
    required: Optional[bool] = None,
    note: Optional[str] = None,
    waiting_on: Optional[str] = None,
    recheck_at: Optional[str] = None,
    event_text: Optional[str] = None,
    refs: Optional[List[Dict[str, Any]]] = None,
    items: Optional[List[Dict[str, Any]]] = None,
    ref: Optional[Dict[str, Any]] = None,
    external_id: Optional[str] = None,
    ref_kind: Optional[str] = None,
    query: Optional[str] = None,
    include_closed: Optional[bool] = False,
    proposal: Optional[Dict[str, Any]] = None,
    updates: Optional[List[Dict[str, Any]]] = None,
    offset: Optional[int] = 0,
    limit: Optional[int] = None,
    view: Optional[str] = None,
    has_proposal: Optional[bool] = None,
) -> str:
    """Dispatch a checklist action and return compact JSON. Corrections are returned as errors the model can act on."""
    from api.dependencies import get_sqlite_knowledge_service
    from api.services.agent_processing.shared import get_current_agent_context
    from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import (
        AgentChecklistService,
        ChecklistError,
    )

    given = {
        "title": title, "detail": detail, "status": status, "required": required, "note": note,
        "waiting_on": waiting_on, "recheck_at": recheck_at,
    }
    try:
        service = AgentChecklistService(get_sqlite_knowledge_service(), require_proposal_fields=True)
        context = get_current_agent_context()
        normalized = (action or "").strip().lower()
        if normalized == "list":
            payload = await service.model_list(
                context, include_closed=bool(include_closed), status=status, query=query, required=required,
                has_proposal=has_proposal, offset=offset, limit=limit, view=view,
            )
        elif normalized == "get":
            payload = await service.model_get(context, item=item or "")
        elif normalized == "add" and items:
            if title:
                raise ChecklistError("add takes either title or items, not both")
            payload = await service.model_add_many(context, items)
        elif normalized == "add":
            fields = {key: given[key] for key in _ADD_FIELDS if given[key] is not None}
            payload = await service.model_add(context, title=title or "", refs=refs or [], proposal=proposal, **fields)
        elif normalized == "update" and updates:
            if item or any(value is not None for value in given.values()) or ref or proposal is not None:
                raise ChecklistError("update takes either item with fields, or updates, not both")
            payload = await service.model_update_many(context, updates)
        elif normalized == "update":
            changes = {key: given[key] for key in _UPDATE_FIELDS if given[key] is not None}
            if not changes and not ref and proposal is None:
                raise ChecklistError("update needs at least one field to change, a ref to attach, or a proposal")
            payload = await service.model_update(context, item=item or "", changes=changes, ref=ref, event_text=event_text or "", proposal=proposal)
        elif normalized == "find":
            if not (external_id or query):
                raise ChecklistError("find needs external_id or query")
            payload = await service.model_find(context, external_id=external_id, ref_kind=ref_kind, query=query)
        else:
            raise ChecklistError(f"Unknown action '{action}'. Use list, get, add, update, or find.")
        payload["action"] = normalized
    except ValueError as error:
        payload = {"success": False, "action": (action or "").strip().lower(), "error": str(error)}
    except Exception as error:
        logger.warning("Checklist action failed: %s", error, exc_info=True)
        payload = {"success": False, "action": (action or "").strip().lower(), "error": f"The checklist is unavailable right now: {error}"}
    return json.dumps(payload, ensure_ascii=False, default=str)


def create_checklist_tool(profile=None) -> StructuredTool:
    """Create the checklist tool. Small models get the slim description."""
    return StructuredTool.from_function(
        func=_checklist_impl,
        name="checklist",
        description=select_description_for_profile(profile, _FULL_DESCRIPTION, SLIM_DESCRIPTION),
        args_schema=ChecklistInput,
        coroutine=_checklist_impl,
    )
