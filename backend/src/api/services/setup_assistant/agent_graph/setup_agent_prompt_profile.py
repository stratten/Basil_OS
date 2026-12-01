"""Compact prompt and tool profile for the setup agent when the model's context window is small.

The full setup prompt is about 83,000 characters and the setup tools add about 20,000 more, which is roughly 34,000 estimated tokens before the user has said anything. A 24GB Mac loads a local model with about 38,000 tokens of context, so the full profile leaves no room for the conversation. The compact profile keeps the always-needed core, adds only the topics a turn is about, and lets the model load any other topic with `get_setup_guidance`. The full profile is unchanged and is still used for cloud models and large windows.
"""

from __future__ import annotations

import re
from typing import Any, Awaitable, Callable, Iterable, Optional

from langchain.agents.middleware import AgentMiddleware, ModelRequest, ModelResponse
from langchain_core.tools import StructuredTool
from pydantic import BaseModel, Field

from api.core.models.preferences import MemoryIntelligenceSettings
from api.routes.setup_assistant.models import SetupAgentRequest, SetupAssistantPhase
from api.services.setup_assistant.agent_graph.setup_agent_system_prompt import (
    FINALIZE_MODE_PROMPT_SECTION,
    SETUP_PROMPT_SECTIONS,
    SetupPromptTopic,
    build_capture_state_prompt_section,
    build_menu_bar_inventory_section,
    build_setup_visuals_inventory_section,
)

# The full profile needs about 34,000 tokens of fixed prompt plus roughly 20,000 for the conversation, so a smaller prompt budget gets the compact profile.
COMPACT_PROFILE_BUDGET_TOKENS = 56_000
GUIDANCE_TOOL_NAME = "get_setup_guidance"

TOPIC_DESCRIPTIONS: dict[SetupPromptTopic, str] = {
    SetupPromptTopic.agenda: "the session agenda, its status updates, and agenda confirmations",
    SetupPromptTopic.email_demo: "Dill: picking a real email, drafting a reply, launching a Dill session, and reading back its result",
    SetupPromptTopic.paprika: "Paprika: choosing a concrete task, calendar and mail app choices, launching a task, and reading back its result",
    SetupPromptTopic.interview: "getting to know how the user works, saving their preferences, and what to run by them first",
    SetupPromptTopic.connections: "connecting a web service, registering a local MCP server, and what to offer for installed apps",
    SetupPromptTopic.models: "local model downloads, hardware fit, and disk space",
    SetupPromptTopic.api_keys: "checking a saved API key and troubleshooting it",
    SetupPromptTopic.visuals: "showing setup visuals",
    SetupPromptTopic.menu_bar: "walking through the menu bar dropdown",
    SetupPromptTopic.invocation: "hotkeys, voice, settings changes, appearance, and activity capture",
    SetupPromptTopic.home_todos: "Basil Home and To-Dos",
    SetupPromptTopic.wrap_up: "the wrap-up recap and what is ready or deferred",
}

# Agenda item id -> the topics its work needs.
_AGENDA_ITEM_TOPICS: dict[str, frozenset[SetupPromptTopic]] = {
    "setup_local_reasoning_model": frozenset({SetupPromptTopic.models}),
    "setup_local_transcription_model": frozenset({SetupPromptTopic.models}),
    "connect_email_account": frozenset({SetupPromptTopic.connections, SetupPromptTopic.email_demo}),
    "capture_writing_voice_samples": frozenset({SetupPromptTopic.email_demo}),
    "learn_interaction_preferences": frozenset({SetupPromptTopic.interview}),
    "learn_help_priorities": frozenset({SetupPromptTopic.interview, SetupPromptTopic.connections}),
    "choose_learning_preferences": frozenset({SetupPromptTopic.interview}),
    "confirm_activity_capture_preferences": frozenset({SetupPromptTopic.invocation}),
    "intro_dill": frozenset({SetupPromptTopic.email_demo}),
    "intro_paprika": frozenset({SetupPromptTopic.paprika}),
    "choose_invocation_preferences": frozenset({SetupPromptTopic.invocation, SetupPromptTopic.menu_bar}),
    "literacy_basil_home_and_todos": frozenset({SetupPromptTopic.home_todos}),
    "literacy_status_bubble_colors": frozenset({SetupPromptTopic.visuals, SetupPromptTopic.menu_bar}),
    "literacy_menu_bar_item": frozenset({SetupPromptTopic.menu_bar, SetupPromptTopic.visuals}),
    "literacy_agent_task_widget": frozenset({SetupPromptTopic.visuals, SetupPromptTopic.paprika}),
    "literacy_double_tap_capture": frozenset({SetupPromptTopic.invocation}),
}

_KEYWORD_TOPICS: tuple[tuple[SetupPromptTopic, re.Pattern[str]], ...] = (
    (SetupPromptTopic.email_demo, re.compile(r"\b(dill|e-?mail|inbox|reply|draft)", re.I)),
    (SetupPromptTopic.paprika, re.compile(r"\b(paprika|task|calendar)", re.I)),
    (SetupPromptTopic.models, re.compile(r"\b(model|download|disk|offline)", re.I)),
    (SetupPromptTopic.api_keys, re.compile(r"\b(api key|anthropic|openai|gemini)", re.I)),
    (SetupPromptTopic.connections, re.compile(r"\b(connect|mcp|server|slack|github|linear|notion|messag)", re.I)),
    (SetupPromptTopic.invocation, re.compile(r"\b(hotkey|shortcut|voice|wake|appearance|colou?r|font|setting|capture)", re.I)),
    (SetupPromptTopic.menu_bar, re.compile(r"\bmenu", re.I)),
    (SetupPromptTopic.interview, re.compile(r"\b(frustrat|prefer|remember|learn|profile|tone)", re.I)),
    (SetupPromptTopic.wrap_up, re.compile(r"\b(wrap|finish|done with setup|summary)", re.I)),
)

_OUTCOME_KIND_TOPICS: tuple[tuple[str, SetupPromptTopic], ...] = (
    ("agent_task", SetupPromptTopic.paprika),
    ("assistant_session", SetupPromptTopic.email_demo),
    ("model_downloads", SetupPromptTopic.models),
)

_DISCOVERY_TOOL_NAMES = frozenset({
    "discover_email_clients",
    "discover_installed_apps",
    "discover_connections",
    "discover_local_models",
    "discover_user_profile",
    "discover_permissions",
    "check_model_status",
})
_ORIENTATION_TOOL_NAMES = _DISCOVERY_TOOL_NAMES | {"narrate_progress", "note_observation"}
_CONVERSATION_TOOL_NAMES = _DISCOVERY_TOOL_NAMES | {
    "say",
    "set_chips",
    "narrate_progress",
    "note_observation",
    "propose_consent_receipt",
    "propose_mutation",
    GUIDANCE_TOOL_NAME,
}
_TOPIC_TOOL_NAMES: dict[SetupPromptTopic, frozenset[str]] = {
    SetupPromptTopic.agenda: frozenset({"propose_session_agenda", "mark_agenda_item", "request_agenda_item_confirmation"}),
    SetupPromptTopic.email_demo: frozenset({"peek_recent_inbox_emails", "pull_inbox_email_for_dill", "discover_writing_sample_candidates"}),
    SetupPromptTopic.paprika: frozenset({"discover_calendar_apps"}),
    SetupPromptTopic.api_keys: frozenset({"check_provider_key"}),
    SetupPromptTopic.visuals: frozenset({"show_setup_visual"}),
    SetupPromptTopic.menu_bar: frozenset({"show_setup_visual"}),
    SetupPromptTopic.wrap_up: frozenset({"propose_wrap_up"}),
}
_FINALIZE_TOOL_NAMES = frozenset({"say", "propose_wrap_up"})


def use_compact_profile(prompt_budget_tokens: Optional[int]) -> bool:
    """True when the model's prompt budget is too small for the full setup prompt and tools. An unknown budget keeps the full profile."""
    return prompt_budget_tokens is not None and prompt_budget_tokens < COMPACT_PROFILE_BUDGET_TOKENS


def select_prompt_topics(request: SetupAgentRequest, *, finalize_mode: bool) -> frozenset[SetupPromptTopic]:
    """The topics this turn is about: the working agenda items, what the user just said, and any launched-work outcomes."""
    if finalize_mode:
        return frozenset({SetupPromptTopic.wrap_up})
    if request.phase == SetupAssistantPhase.deterministic_discovery:
        return frozenset()
    topics: set[SetupPromptTopic] = {SetupPromptTopic.agenda}
    message = request.latest_message
    for goal in request.session_goals:
        if not isinstance(goal, dict):
            continue
        title = str(goal.get("title") or "")
        if goal.get("status") == "in_progress" or (title and title in message):
            topics.update(_AGENDA_ITEM_TOPICS.get(str(goal.get("id") or ""), ()))
    for topic, pattern in _KEYWORD_TOPICS:
        if pattern.search(message):
            topics.add(topic)
    for outcome in request.execution_outcomes:
        kind = str(outcome.get("kind") or "") if isinstance(outcome, dict) else ""
        topics.update(topic for prefix, topic in _OUTCOME_KIND_TOPICS if kind.startswith(prefix))
    if request.current_step_context.get("guided_profile") or request.current_step_context.get("imported_context"):
        topics.add(SetupPromptTopic.interview)
    return frozenset(topics)


def topic_guidance(topic: SetupPromptTopic, capture_state: Optional[MemoryIntelligenceSettings]) -> str:
    """Every section of one topic, followed by the generated inventory that topic reads from."""
    text = "".join(section for section_topic, section in SETUP_PROMPT_SECTIONS if section_topic == topic).strip()
    if topic == SetupPromptTopic.interview:
        text += build_capture_state_prompt_section(capture_state)
    if topic == SetupPromptTopic.visuals:
        text += build_setup_visuals_inventory_section()
    if topic == SetupPromptTopic.menu_bar:
        text += build_menu_bar_inventory_section()
    return text


def _compact_mode_note(loaded: Iterable[SetupPromptTopic]) -> str:
    loaded_set = set(loaded)
    waiting = [topic for topic in SetupPromptTopic if topic not in loaded_set]
    lines = [
        "\n\nCOMPACT MODE:",
        "This conversation runs on a model with a small context window, so detailed guidance for each topic is loaded only when it is needed.",
        f"Before you start work on a topic that is not loaded yet, call `{GUIDANCE_TOOL_NAME}` with its name, read the result, and then follow it. The tools for that topic become available after you load it.",
        "Topics you can load: " + "; ".join(f"`{topic.value}` ({TOPIC_DESCRIPTIONS[topic]})" for topic in waiting) + "." if waiting else "All topics are loaded.",
        "Tools that are not offered this turn are not available. Never describe a capability you have not loaded guidance for.",
    ]
    return "\n".join(lines) + "\n"


def build_compact_setup_agent_system_prompt(
    capture_state: Optional[MemoryIntelligenceSettings],
    topics: frozenset[SetupPromptTopic],
    *,
    finalize_mode: bool = False,
) -> str:
    """The core sections, the sections of the selected topics in their original order, and the note that explains how to load the rest."""
    parts = [section for topic, section in SETUP_PROMPT_SECTIONS if topic is None or topic in topics]
    if SetupPromptTopic.interview in topics:
        parts.append(build_capture_state_prompt_section(capture_state))
    if SetupPromptTopic.visuals in topics:
        parts.append(build_setup_visuals_inventory_section())
    if SetupPromptTopic.menu_bar in topics or SetupPromptTopic.invocation in topics:
        parts.append(build_menu_bar_inventory_section())
    parts.append(_compact_mode_note(topics))
    if finalize_mode:
        parts.append(FINALIZE_MODE_PROMPT_SECTION)
    return "".join(parts)


class SetupGuidanceInput(BaseModel):
    topic: SetupPromptTopic = Field(description="The topic to load guidance for.")


def create_setup_guidance_tool(
    loaded_topics: set[SetupPromptTopic],
    capture_state: Optional[MemoryIntelligenceSettings],
) -> StructuredTool:
    """The tool that loads one topic's guidance and unlocks that topic's tools for the rest of the turn."""

    async def get_setup_guidance(topic: SetupPromptTopic) -> str:
        if topic in loaded_topics:
            return f"The `{topic.value}` guidance is already loaded in your instructions. Follow it."
        loaded_topics.add(topic)
        return f"Guidance for `{topic.value}`. Follow it from now on in this turn.\n\n{topic_guidance(topic, capture_state)}"

    return StructuredTool.from_function(
        coroutine=get_setup_guidance,
        name=GUIDANCE_TOOL_NAME,
        description="Load the detailed guidance for one setup topic before you work on it. Topics: " + "; ".join(f"{topic.value} ({description})" for topic, description in TOPIC_DESCRIPTIONS.items()) + ".",
        args_schema=SetupGuidanceInput,
    )


def visible_tool_names(phase: SetupAssistantPhase, loaded_topics: Iterable[SetupPromptTopic], *, finalize_mode: bool) -> frozenset[str]:
    """The tool names the model is offered right now."""
    if finalize_mode:
        return _FINALIZE_TOOL_NAMES
    if phase == SetupAssistantPhase.deterministic_discovery:
        return _ORIENTATION_TOOL_NAMES
    names = set(_CONVERSATION_TOOL_NAMES)
    for topic in loaded_topics:
        names.update(_TOPIC_TOOL_NAMES.get(topic, ()))
    return frozenset(names)


def _tool_name(tool: Any) -> str:
    return str(tool.get("name") if isinstance(tool, dict) else getattr(tool, "name", "") or "")


class CompactSetupToolMiddleware(AgentMiddleware):
    """Offer the model only the tools of the loaded topics. Every tool stays registered, so a call to a hidden tool still runs.

    This is the outermost middleware, so the recovery middleware measures the prompt with the tools the model is actually sent.
    """

    def __init__(self, *, phase: SetupAssistantPhase, loaded_topics: set[SetupPromptTopic], finalize_mode: bool) -> None:
        super().__init__()
        self.phase = phase
        self.loaded_topics = loaded_topics
        self.finalize_mode = finalize_mode

    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> Any:
        visible = visible_tool_names(self.phase, self.loaded_topics, finalize_mode=self.finalize_mode)
        offered = [tool for tool in list(request.tools or []) if _tool_name(tool) in visible]
        return await handler(request.override(tools=offered))
