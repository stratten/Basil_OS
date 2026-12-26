"""Authorization and dispatch of one verified, non-pair command (Companion 4, executor pipeline steps 6 to 8).

Everything used to authorize a command is read again from the executor's own records. The controller only names the task, the item and the
hash of what it was shown.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

from .models import TaskOrigin, TrustedPeer
from .canonical import now_timestamp
from .ports import CommandDispatcher, DispatchResult, TaskSnapshot, TaskSource, WaitingEntry
from .projection import action_hash
from .store import SubstrateStore

MAX_PROMPT_CHARS = 8000
MAX_NOTE_CHARS = 8000
MAX_APPROVAL_NOTE_CHARS = 2000
MAX_FIELD_VALUE_CHARS = 2000
MAX_DECISIONS = 25
PROVIDER_OUTCOMES = ("accept", "decline", "cancel")
LOW_RISKS = ("low", "medium")

ITEM_KIND_BY_COMMAND = {
    "approve": "approval",
    "deny": "approval",
    "answer_clarification": "clarification",
    "answer_command_input": "command_input",
    "answer_provider_interaction": "provider_interaction",
}
RUN_CONTROL_FLAGS = {"pause": "can_pause", "resume": "can_resume", "cancel": "can_cancel", "retry": "can_retry"}


def _text(args: Dict[str, Any], key: str, *, limit: int, allow_empty: bool = False) -> Optional[str]:
    value = args.get(key)
    if not isinstance(value, str) or (not value.strip() and not allow_empty) or len(value) > limit:
        return None
    return value


def _invalid(message: str) -> DispatchResult:
    return DispatchResult.rejected("invalid_args", message)


def _find_entry(task: TaskSnapshot, item_id: Optional[str], kind: str) -> Optional[WaitingEntry]:
    for entry in task.waiting:
        if entry.item_id == item_id and entry.kind == kind:
            return entry
    return None


def _bound_entry(
    task: TaskSnapshot, item_id: Optional[str], expected_hash: Optional[str], kind: str
) -> Tuple[Optional[WaitingEntry], Optional[DispatchResult]]:
    if not item_id:
        return None, _invalid("this command needs an item")
    entry = _find_entry(task, item_id, kind)
    if entry is None:
        return None, DispatchResult.rejected("item_not_found", "that item is not waiting any more")
    if entry.sensitive:
        return None, DispatchResult.rejected("policy_denied", "a sensitive prompt is answered at the desktop")
    if not expected_hash or expected_hash != action_hash(entry.action):
        return None, DispatchResult.rejected("action_hash_mismatch", "the item changed after it was shown")
    return entry, None


def _approval_allowed(peer: TrustedPeer, entry: WaitingEntry) -> bool:
    if peer.approval_policy == "all":
        return True
    if peer.approval_policy == "low_medium_only":
        return entry.risk in LOW_RISKS
    return False


async def apply_command(
    body: Dict[str, Any],
    peer: TrustedPeer,
    tasks: TaskSource,
    dispatcher: CommandDispatcher,
    store: SubstrateStore,
) -> DispatchResult:
    kind: str = body["type"]
    args: Dict[str, Any] = body["args"]
    binds: Dict[str, Any] = body["binds"]
    task_id: Optional[str] = body["task_id"]

    if kind == "start_task":
        prompt = _text(args, "prompt", limit=MAX_PROMPT_CHARS)
        if prompt is None:
            return _invalid("prompt must be 1 to 8000 characters")
        result = await dispatcher.start_task(prompt, peer.peer_id)
        started = result.result.get("task_id") if result.status == "applied" else None
        if isinstance(started, str) and started:
            store.ensure_task_origin(TaskOrigin(started, peer.peer_id, peer.platform, body["cmd_id"], now_timestamp()))
        return result

    if not task_id:
        return _invalid("this command needs a task")
    task = await tasks.snapshot(task_id)
    if task is None:
        return DispatchResult.rejected("task_not_found", "no such task on this computer")

    if kind == "follow_up":
        text = _text(args, "text", limit=MAX_PROMPT_CHARS)
        return _invalid("text must be 1 to 8000 characters") if text is None else await dispatcher.follow_up(task, text)

    if kind in ("approve", "deny"):
        if args.get("remember") is not False:
            return DispatchResult.rejected("policy_denied", "a remote answer never remembers a choice")
        note = _text(args, "note", limit=MAX_APPROVAL_NOTE_CHARS, allow_empty=True) if "note" in args else ""
        if note is None:
            return _invalid("the note is too long")
        entry, failure = _bound_entry(task, binds.get("item_id"), binds.get("action_hash"), "approval")
        if failure is not None:
            return failure
        if kind == "approve" and not _approval_allowed(peer, entry):
            return DispatchResult.rejected("policy_denied", "this device may not approve that risk level")
        return await dispatcher.decide_approval(task, entry, kind == "approve", note)

    if kind == "answer_clarification":
        text = _text(args, "text", limit=MAX_PROMPT_CHARS)
        if text is None:
            return _invalid("text must be 1 to 8000 characters")
        entry, failure = _bound_entry(task, binds.get("item_id"), binds.get("action_hash"), "clarification")
        return failure if failure is not None else await dispatcher.answer_clarification(task, entry, text)

    if kind == "answer_command_input":
        action = args.get("action", "answer")
        value = args.get("value")
        if action not in ("answer", "cancel") or (action == "answer" and not isinstance(value, str)):
            return _invalid("action must be answer or cancel, and an answer needs a value")
        if isinstance(value, str) and len(value) > MAX_FIELD_VALUE_CHARS:
            return _invalid("the value is too long")
        entry, failure = _bound_entry(task, binds.get("item_id"), binds.get("action_hash"), "command_input")
        return failure if failure is not None else await dispatcher.answer_command_input(task, entry, action, value if action == "answer" else None)

    if kind == "answer_provider_interaction":
        outcome = args.get("outcome")
        values = args.get("values", {})
        if outcome not in PROVIDER_OUTCOMES or not isinstance(values, dict):
            return _invalid("outcome must be accept, decline or cancel")
        entry, failure = _bound_entry(task, binds.get("item_id"), binds.get("action_hash"), "provider_interaction")
        if failure is not None:
            return failure
        checked = _check_provider_values(entry, outcome, values)
        if isinstance(checked, DispatchResult):
            return checked
        return await dispatcher.answer_provider_interaction(task, entry, outcome, checked)

    if kind == "submit_checklist_decisions":
        return await _checklist(task, args, dispatcher)

    if kind == "send_note":
        text = _text(args, "text", limit=MAX_NOTE_CHARS)
        if text is None:
            return _invalid("text must be 1 to 8000 characters")
        if not task.can_send_note:
            return _invalid("this task cannot take a note right now")
        return await dispatcher.send_note(task, text)

    if kind in RUN_CONTROL_FLAGS:
        if not getattr(task, RUN_CONTROL_FLAGS[kind]):
            return _invalid(f"this task cannot {kind} right now")
        return await dispatcher.run_control(task, kind)

    return DispatchResult.rejected("command_not_allowed", "that command is not available")


def _check_provider_values(entry: WaitingEntry, outcome: str, values: Dict[str, Any]) -> "Dict[str, str] | DispatchResult":
    fields = {str(field.get("name")): field for field in (entry.fields or ())}
    if outcome != "accept":
        return {}
    clean: Dict[str, str] = {}
    for name, value in values.items():
        field = fields.get(name)
        if field is None or not isinstance(value, str) or len(value) > MAX_FIELD_VALUE_CHARS:
            return _invalid("an answer does not match the question")
        if field.get("kind") == "choice" and value not in field.get("choices", []):
            return _invalid("an answer is not one of the choices")
        clean[name] = value
    for name, field in fields.items():
        if field.get("required") and not clean.get(name):
            return _invalid("a required answer is missing")
    return clean


async def _checklist(task: TaskSnapshot, args: Dict[str, Any], dispatcher: CommandDispatcher) -> DispatchResult:
    raw = args.get("decisions")
    if not isinstance(raw, list) or not raw or len(raw) > MAX_DECISIONS:
        return _invalid("decisions must hold 1 to 25 answers")
    chosen: List[Tuple[WaitingEntry, str, str]] = []
    seen: set[str] = set()
    for decision in raw:
        if not isinstance(decision, dict):
            return _invalid("each decision must be an object")
        item_id, choice = decision.get("item_id"), decision.get("choice")
        text = decision.get("text", "")
        if not isinstance(item_id, str) or not isinstance(choice, str) or not isinstance(text, str) or len(text) > MAX_FIELD_VALUE_CHARS or item_id in seen:
            return _invalid("a decision is malformed")
        seen.add(item_id)
        entry, failure = _bound_entry(task, item_id, decision.get("action_hash"), "checklist_decision")
        if failure is not None:
            return failure
        if entry.options is not None and choice not in [value for value, _ in entry.options]:
            return _invalid("a choice is not one of the options")
        chosen.append((entry, choice, text))
    return await dispatcher.submit_checklist_decisions(task, chosen)
