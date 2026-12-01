"""The orchestrator's hands: its own small voice tools plus the existing Basil tools, unforked."""

from __future__ import annotations

import hashlib
import json
import logging
import re
import typing
import uuid
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, List, Literal, Optional

from langchain_core.tools import StructuredTool
from pydantic import BaseModel, ConfigDict, Field, create_model, field_validator, model_validator

from ..model_budget import VoiceBudget, default_voice_budget
from ..speech_text import spoken_lead
from .ledger import ConfirmationLedger

logger = logging.getLogger(__name__)

MAX_SAYS_PER_TURN = 4
MAX_TASKS_PER_STOP = 5
# The tools that only read. A turn that has called nothing else has changed nothing, so it can be thrown away and redone when the user adds to what they said.
READ_ONLY_TOOLS = frozenset({"find_agent_tasks", "look_back"})


@dataclass
class TurnState:
    """What happened during one orchestrator turn. A new one is made for every turn."""

    utterance: str = ""
    said: list[str] = field(default_factory=list)
    # What Basil said only to fill the wait for a lookup. It is not an answer, so it does not count as the turn having said anything.
    narrated: list[str] = field(default_factory=list)
    awaiting_confirmation: bool = False
    started_task_ids: list[str] = field(default_factory=list)
    actions: list[dict] = field(default_factory=list)
    tool_calls: list[dict] = field(default_factory=list)
    looped: bool = False
    first_call_seconds: Optional[float] = None
    total_seconds: float = 0.0

    def has_side_effects(self) -> bool:
        """Whether the turn has spoken, started work, asked a question or called any tool that is not a plain lookup."""
        return bool(self.said or self.started_task_ids or self.awaiting_confirmation or any(call.get("name") not in READ_ONLY_TOOLS for call in self.tool_calls))


@dataclass
class ToolHooks:
    """Everything the tools need from the voice session, supplied by the session."""

    speak: Callable[..., None]
    ledger: ConfirmationLedger
    submission_service: Callable[[], Any]
    on_task_started: Callable[[str, str], Awaitable[None]]
    waiting_task_ids: Callable[[], set[str]]
    answer_task: Callable[[str, str], Awaitable[bool]]
    on_tool_event: Optional[Callable[[str, dict], None]] = None
    speech_pending: Optional[Callable[[], bool]] = None
    show: Optional[Callable[[str, dict], Awaitable[dict]]] = None
    task_exists: Optional[Callable[[str], Awaitable[bool]]] = None
    watch_task: Optional[Callable[[str], Awaitable[str]]] = None
    settings_engine: Optional[Callable[[], Any]] = None


def _as_list(value: Any) -> Any:
    """Local models often send a list argument as a JSON string, or as ids separated by commas. Accept both."""
    if not isinstance(value, str):
        return value
    text = value.strip()
    if not text:
        return []
    if text.startswith("["):
        try:
            return json.loads(text)
        except ValueError:
            return value
    return [part.strip().strip("'\"") for part in text.split(",") if part.strip()]


def _is_list_annotation(annotation: Any) -> bool:
    if typing.get_origin(annotation) in (list, List):
        return True
    return any(_is_list_annotation(inner) for inner in typing.get_args(annotation))


def make_lenient_about_lists(tool: StructuredTool) -> StructuredTool:
    """Let a tool we do not own accept list arguments sent as JSON strings, by decoding them before its own validation runs."""
    base = tool.args_schema
    list_fields = [name for name, info in base.model_fields.items() if _is_list_annotation(info.annotation)]
    if not list_fields:
        return tool

    def decode(cls: Any, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        decoded = dict(data)
        for name in list_fields:
            if isinstance(decoded.get(name), str):
                decoded[name] = _as_list(decoded[name])
        return decoded

    tool.args_schema = create_model(base.__name__, __base__=base, __validators__={"_decode_list_strings": model_validator(mode="before")(classmethod(decode))})
    return tool


class WatchTaskInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    task_id: str = Field(min_length=1, max_length=80, description="The id of a task that is still running, taken from the list of recent tasks or from find_agent_tasks.")


class ReplyToTaskInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    task_id: str = Field(min_length=1, max_length=80, description="The id of a task that is waiting for the user's input.")
    answer: str = Field(min_length=1, max_length=2000, description="What the user said, passed along as their answer.")


class ShowInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    surface: Literal["task", "settings"] = Field(description="task opens one of the user's tasks on screen. settings opens the Settings window.")
    task_id: Optional[str] = Field(default=None, max_length=80, description="Required for task: an id from find_agent_tasks.")
    tab: Optional[str] = Field(default=None, max_length=40, description="Optional for settings: the tab to open, such as models or appearance.")


class SayInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, description="What to say out loud, in plain sentences with no Markdown. You decide how much of the answer suits listening: read prose or a short list in full, say the substance of a long answer, and for a table, code or a long list do not read it out, say that the full output is on screen and offer to give the highlights.")
    details: Optional[str] = Field(default=None, description="The complete written answer in Markdown, shown on the user's screen. Use it whenever the answer has substance: a summary, a list, a table, results, steps or code. Leave it out when the spoken text already covers the whole answer.")


class StartAgentTaskInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    task_prompt: str = Field(min_length=1, description="The complete, standalone description of the work, including every detail the user gave.")


class AskToConfirmInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=240, description="A short yes or no question to speak to the user.")
    task_ids: List[str] = Field(default_factory=list, max_length=MAX_TASKS_PER_STOP, description="A list of the ids of the tasks the answer would apply to, when the question is about stopping tasks.")

    _lenient_task_ids = field_validator("task_ids", mode="before")(_as_list)


class VoiceManageInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["stop", "archive", "unarchive"] = Field(description="stop cancels running work and needs the user's yes first. archive hides a finished task. unarchive brings it back.")
    task_ids: List[str] = Field(min_length=1, max_length=MAX_TASKS_PER_STOP, description="A list of ids returned by find_agent_tasks.")
    reason: Optional[str] = Field(default=None, max_length=300, description="One plain sentence on why.")

    _lenient_task_ids = field_validator("task_ids", mode="before")(_as_list)


def _json(payload: dict) -> str:
    return json.dumps(payload, ensure_ascii=False, default=str)


def _normalized(text: str) -> str:
    return re.sub(r"[^a-z0-9 ]+", "", text.lower()).strip()


def _title_from_prompt(prompt: str) -> str:
    return " ".join(prompt.split())[:80]


# A Markdown table row or a code fence: written output that cannot be heard as it stands.
_UNSPEAKABLE = re.compile(r"^\s*\|.*\|\s*$|```", re.MULTILINE)
UNSPEAKABLE_TEXT_GUIDANCE = (
    "Your text contains a table or code, which cannot be read aloud and was not spoken. Put it in details, as a Markdown table or code block, never as HTML. "
    "In text, say in a sentence or two that the full output is on screen, and offer to give the highlights. Call say again."
)


def _create_say_tool(hooks: ToolHooks, turn: TurnState, answer_chars: int) -> StructuredTool:
    refused_unspeakable: list[str] = []

    async def say(text: str, details: Optional[str] = None) -> str:
        spoken = (text or "").strip()
        if not spoken:
            return _json({"spoken": False, "error": "Nothing to say."})
        written = (details or "").strip() or None
        if _UNSPEAKABLE.search(spoken):
            # Once, tell the model what to do instead. A model that sends it again gets it as written: the speech queue turns a table or code into a note that it is on screen, so nothing is read out and the turn cannot loop.
            if not refused_unspeakable:
                refused_unspeakable.append(spoken)
                return _json({"spoken": False, "error": UNSPEAKABLE_TEXT_GUIDANCE})
            written = written or spoken
        if len(spoken) > answer_chars:
            # Nothing the model can emit is longer than its answer budget, so this only ever trims a runaway: whole sentences, as plain text.
            spoken = spoken_lead(spoken, answer_chars)
        if _normalized(spoken) in {_normalized(earlier) for earlier in turn.said}:
            return _json({"spoken": False, "note": "You already said that. Stop now."})
        if len(turn.said) >= MAX_SAYS_PER_TURN:
            return _json({"spoken": False, "note": "You have said enough this turn. Stop now."})
        turn.said.append(spoken)
        if written is None:
            hooks.speak(spoken)
        else:
            hooks.speak(spoken, shown=written[:answer_chars])
        return _json({"spoken": True, "note": "Said. If you have nothing else to do, stop."})

    return StructuredTool.from_function(coroutine=say, name="say", description="Answer the user. text is what you say out loud, which you shape for the ear: read what suits listening, and for a table, code or a long list say it is on screen and offer the highlights. details is the complete written answer in Markdown, shown on screen, for any answer with substance. Use it last, after the tools you needed.", args_schema=SayInput)


def _create_start_task_tool(hooks: ToolHooks, turn: TurnState) -> StructuredTool:
    started_by_prompt: dict[str, str] = {}

    async def start_agent_task(task_prompt: str) -> str:
        prompt = (task_prompt or "").strip()
        if not prompt:
            return _json({"success": False, "error": "task_prompt must describe the work completely."})
        key = hashlib.sha256(prompt.encode("utf-8")).hexdigest()
        if key in started_by_prompt:
            return _json({"success": True, "agent_task_id": started_by_prompt[key], "already_started": True, "note": "This work was already started this turn."})
        from api.services.agent_processing.tools.internal_basil_tools.separate_agent_task_tool import _direct_submitter

        submitter = _direct_submitter(hooks.submission_service())
        if submitter is None:
            return _json({"success": False, "error": "Starting a task is unavailable right now. Tell the user it could not be started."})
        task_id = str(uuid.uuid4())
        try:
            result = await submitter.process_agent_task_direct(
                agent_task=prompt,
                display_prompt_markdown=turn.utterance or None,
                agent_task_id=task_id,
            )
        except Exception as exc:
            logger.warning("Voice orchestrator could not start a task: %s", exc, exc_info=True)
            return _json({"success": False, "error": str(exc)})
        if not isinstance(result, dict) or not result.get("success", False):
            reason = result.get("error") or result.get("message") if isinstance(result, dict) else None
            return _json({"success": False, "error": str(reason or "The task was not accepted.")})
        started_by_prompt[key] = task_id
        turn.started_task_ids.append(task_id)
        turn.actions.append({"kind": "started_task", "task_id": task_id, "title": _title_from_prompt(prompt)})
        await hooks.on_task_started(task_id, prompt)
        return _json({"success": True, "agent_task_id": task_id, "note": "The task is now running. It has not produced anything yet, so do not describe any result. Tell the user it is started."})

    return StructuredTool.from_function(
        coroutine=start_agent_task,
        name="start_agent_task",
        description="Hand real work to a Basil agent task: writing, research, files, email, browsing, or anything beyond a quick answer. Write task_prompt so it stands alone.",
        args_schema=StartAgentTaskInput,
    )


def _create_reply_tool(hooks: ToolHooks, turn: TurnState) -> StructuredTool:
    async def reply_to_task(task_id: str, answer: str) -> str:
        identifier = (task_id or "").strip()
        if identifier not in hooks.waiting_task_ids():
            return _json({"success": False, "error": "That task is not waiting for the user's input. Check the list of tasks waiting, or ask the user which one they mean."})
        if not await hooks.answer_task(identifier, (answer or "").strip()):
            return _json({"success": False, "error": "The answer could not be passed along. Tell the user."})
        turn.actions.append({"kind": "answered_task", "task_id": identifier})
        return _json({"success": True, "note": "The answer was passed to the task. Tell the user briefly."})

    return StructuredTool.from_function(
        coroutine=reply_to_task,
        name="reply_to_task",
        description="Pass the user's spoken answer to a task that is waiting for their input. Only for tasks listed as waiting for the user's input.",
        args_schema=ReplyToTaskInput,
    )


async def _send_native_command(verb: str, params: dict) -> dict:
    from api.services.app_control.native_command_bridge import send_native_command

    return await send_native_command(verb, params)


def _create_show_tool(hooks: ToolHooks, turn: TurnState) -> StructuredTool:
    async def show(surface: str, task_id: Optional[str] = None, tab: Optional[str] = None) -> str:
        if surface == "task":
            identifier = (task_id or "").strip()
            if not identifier:
                return _json({"success": False, "error": "task_id is required to show a task. Look the task up with find_agent_tasks first."})
            if hooks.task_exists is None or not await hooks.task_exists(identifier):
                return _json({"success": False, "error": "That is not a task Basil knows. Look it up with find_agent_tasks and use the id it returns."})
            verb, params = "open_task", {"task_id": identifier}
        else:
            verb, params = "open_settings", ({"tab": tab.strip()} if tab and tab.strip() else {})
        outcome = await (hooks.show or _send_native_command)(verb, params)
        if not outcome.get("ok"):
            return _json({"success": False, "error": str(outcome.get("error") or "The Basil app could not show that.")})
        turn.actions.append({"kind": "showed", "surface": surface})
        return _json({"success": True, "note": "It is on the user's screen now. Tell them briefly."})

    return StructuredTool.from_function(
        coroutine=show,
        name="show",
        description="Put a task or the Settings window on the user's screen. Use it when asked to open, show or pull up something. For a task, find its id first.",
        args_schema=ShowInput,
    )


def _create_watch_tool(hooks: ToolHooks, turn: TurnState) -> StructuredTool:
    async def watch_task(task_id: str) -> str:
        identifier = (task_id or "").strip()
        if not identifier or hooks.watch_task is None:
            return _json({"success": False, "error": "Watching a task is unavailable right now."})
        outcome = await hooks.watch_task(identifier)
        if outcome == "watching":
            turn.actions.append({"kind": "watching_task", "task_id": identifier})
            return _json({"success": True, "note": "Basil will tell the user when that task finishes. Confirm it briefly."})
        if outcome == "finished":
            return _json({"success": False, "error": "That task has already finished. Use find_agent_tasks to read its result instead."})
        return _json({"success": False, "error": "That is not a task Basil knows. Look it up with find_agent_tasks and use the id it returns."})

    return StructuredTool.from_function(
        coroutine=watch_task,
        name="watch_task",
        description="Promise to tell the user when a task that is still running finishes. Tasks you start are watched automatically, so use this only for an earlier task the user asks to be told about.",
        args_schema=WatchTaskInput,
    )


def _create_ask_tool(hooks: ToolHooks, turn: TurnState) -> StructuredTool:
    async def ask_to_confirm(question: str, task_ids: Optional[List[str]] = None) -> str:
        asked = " ".join((question or "").split())
        if not asked:
            return _json({"asked": False, "error": "A question is required."})
        if turn.awaiting_confirmation:
            return _json({"asked": False, "note": "You already asked. Stop now and wait for the user's answer."})
        hooks.ledger.ask(asked, task_ids or [])
        turn.awaiting_confirmation = True
        turn.actions.append({"kind": "asked_to_confirm", "question": asked})
        hooks.speak(asked)
        return _json({"asked": True, "note": "The question was spoken. Stop now and wait for the user's answer."})

    return StructuredTool.from_function(
        coroutine=ask_to_confirm,
        name="ask_to_confirm",
        description="Ask the user a yes or no question out loud and wait. Use it before stopping a task, or when a request is ambiguous or could cause something hard to undo. Do not also say the question.",
        args_schema=AskToConfirmInput,
    )


def _create_manage_tool(hooks: ToolHooks, turn: TurnState, manage_tool: StructuredTool) -> StructuredTool:
    async def manage_agent_tasks(action: str, task_ids: List[str], reason: Optional[str] = None) -> str:
        if action == "stop" and not hooks.ledger.authorizes(task_ids):
            return _json(
                {
                    "success": False,
                    "refused": True,
                    "error": "Stopping a task needs the user's yes first. Call ask_to_confirm with these task_ids, then stop and wait for the answer.",
                }
            )
        outcome = await manage_tool.coroutine(action=action, task_ids=task_ids, reason=reason)
        if action == "stop":
            hooks.ledger.spend(task_ids)
        turn.actions.append({"kind": f"{action}_tasks", "task_ids": list(task_ids)})
        return outcome

    return StructuredTool.from_function(
        coroutine=manage_agent_tasks,
        name="manage_agent_tasks",
        description="Stop, archive or unarchive tasks by id, using ids from find_agent_tasks. Stopping is refused unless the user already said yes to a question naming those ids. The result says which tasks changed.",
        args_schema=VoiceManageInput,
    )


def _bounded_to_budget(tool: StructuredTool, limit: int, fit: Callable[[str, int], str]) -> StructuredTool:
    """Keep a tool we do not own inside the model's tool-result budget. Reading one finished task's full result can be far larger than a small model can take, so an oversized answer becomes its first part plus a note."""
    original = tool.coroutine

    async def bounded(*args: Any, **kwargs: Any) -> str:
        return fit(await original(*args, **kwargs), limit)

    tool.coroutine = bounded
    return tool


def create_orchestrator_tools(hooks: ToolHooks, turn: TurnState, profile: Any = None, include_settings: bool = False, budget: Optional[VoiceBudget] = None) -> list[StructuredTool]:
    """Build the turn-bound tool set. The delete action and any approval are deliberately not offered. recall_agent_tasks is left out because it overlaps find_agent_tasks and look_back and the small local model chose it badly in the replay (see 01-p1-core.md). look_back replaced query_unified_history in the same slot so the tool count did not grow: it adds search by words from any date and opening one record (see 09-retrieval.md). app_settings is offered only on turns that look like a settings request, because a tenth tool made the small local model stop answering waiting tasks (see 07-p6-expansion.md)."""
    from api.services.agent_processing.tools.internal_basil_tools.agent_task_management_tool import create_agent_task_management_tools
    from .history_tool import create_look_back_tool, fit_to_budget
    from .settings_tool import create_settings_tool

    sizes = budget or default_voice_budget()
    find_tool, original_manage = create_agent_task_management_tools(agent_task_id=None, root_task_id=None, submission_service=hooks.submission_service())
    return [
        _create_start_task_tool(hooks, turn),
        _bounded_to_budget(make_lenient_about_lists(find_tool), sizes.tool_result_chars, fit_to_budget),
        _create_manage_tool(hooks, turn, original_manage),
        _create_reply_tool(hooks, turn),
        _create_show_tool(hooks, turn),
        _create_watch_tool(hooks, turn),
        *([create_settings_tool(hooks, turn)] if include_settings else []),
        create_look_back_tool(sizes),
        _create_ask_tool(hooks, turn),
        _create_say_tool(hooks, turn, sizes.answer_chars),
    ]
