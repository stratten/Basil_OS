"""The setup agent's compact profile fits a small local window, and the full profile is unchanged for everything else."""

from __future__ import annotations

import itertools
from types import SimpleNamespace
from typing import Any

import pytest
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage, HumanMessage

import api.main  # noqa: F401  (loads the route and service modules in their supported order)
from api.routes.setup_assistant.models import (
    SetupAgentModelAccess,
    SetupAgentModelAccessMode,
    SetupAgentRequest,
    SetupAssistantPhase,
)
from api.services.agent_processing.lifecycle.execution_graph.context_window_budget import (
    estimate_prompt_tokens,
    prompt_budget_tokens,
)
from api.services.setup_assistant.agent_graph.setup_agent_prompt_profile import (
    COMPACT_PROFILE_BUDGET_TOKENS,
    GUIDANCE_TOOL_NAME,
    CompactSetupToolMiddleware,
    build_compact_setup_agent_system_prompt,
    create_setup_guidance_tool,
    select_prompt_topics,
    use_compact_profile,
    visible_tool_names,
)
from api.services.setup_assistant.agent_graph.setup_agent_runtime import SetupAgentRuntime
from api.services.setup_assistant.agent_graph.setup_agent_system_prompt import (
    SETUP_AGENT_LANGCHAIN_SYSTEM_PROMPT,
    SETUP_PROMPT_SECTIONS,
    SetupPromptTopic,
    build_setup_agent_system_prompt,
)
from api.services.setup_assistant.agent_graph.setup_agent_tooling.tool_registry import create_setup_agent_tools_for_factory

# A 24GB Mac loads Qwen3.5-9B with about 37,900 tokens of context, which leaves a prompt budget of about 31,900.
SMALL_WINDOW_TOKENS = 37_900
# The most the compact profile may spend before the conversation starts: a turn with the agenda and two more topics loaded.
COMPACT_FIXED_TOKEN_CEILING = 19_000


def _all_tools() -> list[Any]:
    class Factory:
        def __getattr__(self, name):
            async def _unused(*args, **kwargs):
                return {}

            return _unused

    return create_setup_agent_tools_for_factory(Factory())


def _request(message: str = "hello", phase=SetupAssistantPhase.agent_synthesis, **fields) -> SetupAgentRequest:
    return SetupAgentRequest(
        latest_message=message,
        phase=phase,
        setup_agent_model_access=SetupAgentModelAccess(mode=SetupAgentModelAccessMode.local, resolved=True),
        **fields,
    )


def _fixed_tokens(system_prompt: str, tools: list[Any]) -> int:
    return estimate_prompt_tokens([], system_text=system_prompt, tools=tools)


def _offered_tools(request: SetupAgentRequest, topics: frozenset[SetupPromptTopic], *, finalize_mode: bool = False) -> list[Any]:
    visible = visible_tool_names(request.phase, topics, finalize_mode=finalize_mode)
    return [tool for tool in _all_tools() if tool.name in visible]


def test_the_full_prompt_is_the_sections_in_their_original_order():
    assert SETUP_AGENT_LANGCHAIN_SYSTEM_PROMPT == "".join(text for _, text in SETUP_PROMPT_SECTIONS)
    assert build_setup_agent_system_prompt(None).startswith("You are Basil, the setup concierge for Basil.")
    assert SETUP_AGENT_LANGCHAIN_SYSTEM_PROMPT.rstrip().endswith("The user should feel like you are learning enough to be useful, not interrogating them.")


def test_every_topic_owns_at_least_one_section():
    owned = {topic for topic, _ in SETUP_PROMPT_SECTIONS if topic is not None}
    assert owned == set(SetupPromptTopic)


def test_the_full_profile_does_not_fit_a_24gb_mac_but_the_compact_profile_does():
    budget = prompt_budget_tokens(SimpleNamespace(max_tokens=None), SMALL_WINDOW_TOKENS)
    full_tokens = _fixed_tokens(build_setup_agent_system_prompt(None), _all_tools())
    request = _request("Let's do the model download next.")
    topics = select_prompt_topics(request, finalize_mode=False) | {SetupPromptTopic.interview}
    compact_prompt = build_compact_setup_agent_system_prompt(None, topics)
    compact_tokens = _fixed_tokens(compact_prompt, [*_offered_tools(request, topics), create_setup_guidance_tool(set(topics), None)])

    assert use_compact_profile(budget)
    assert full_tokens > budget
    assert compact_tokens <= COMPACT_FIXED_TOKEN_CEILING
    assert budget - compact_tokens >= 12_000


def test_the_worst_case_compact_turn_with_every_topic_loaded_is_still_smaller_than_the_full_profile():
    every_topic = frozenset(SetupPromptTopic)
    request = _request()
    compact_tokens = _fixed_tokens(build_compact_setup_agent_system_prompt(None, every_topic), _offered_tools(request, every_topic))

    assert compact_tokens <= _fixed_tokens(build_setup_agent_system_prompt(None), _all_tools())


def test_the_orientation_turn_carries_only_the_core_and_the_discovery_tools():
    request = _request(phase=SetupAssistantPhase.deterministic_discovery)
    topics = select_prompt_topics(request, finalize_mode=False)
    prompt = build_compact_setup_agent_system_prompt(None, topics)
    names = {tool.name for tool in _offered_tools(request, topics)}

    assert topics == frozenset()
    assert "Dill email setup must be grounded" not in prompt
    assert "Model downloads must be grounded" not in prompt
    assert "propose_session_agenda" not in names
    assert "say" not in names
    assert {"narrate_progress", "note_observation", "discover_connections"} <= names


def test_the_finalize_turn_carries_the_wrap_up_and_nothing_else_to_call():
    request = _request()
    topics = select_prompt_topics(request, finalize_mode=True)
    prompt = build_compact_setup_agent_system_prompt(None, topics, finalize_mode=True)

    assert topics == frozenset({SetupPromptTopic.wrap_up})
    assert "FINALIZE MODE:" in prompt
    assert visible_tool_names(request.phase, topics, finalize_mode=True) == frozenset({"say", "propose_wrap_up"})


@pytest.mark.parametrize(
    "message, goals, outcomes, expected",
    [
        ("Hi", [], [], {SetupPromptTopic.agenda}),
        ("Can Dill draft a reply for me?", [], [], {SetupPromptTopic.agenda, SetupPromptTopic.email_demo}),
        ("Let's do \"Download a private model\" next.", [{"id": "setup_local_reasoning_model", "title": "Download a private model", "status": "pending"}], [], {SetupPromptTopic.agenda, SetupPromptTopic.models}),
        ("ok", [{"id": "intro_paprika", "title": "Meet Paprika", "status": "in_progress"}], [], {SetupPromptTopic.agenda, SetupPromptTopic.paprika}),
        ("ok", [{"id": "intro_paprika", "title": "Meet Paprika", "status": "pending"}], [], {SetupPromptTopic.agenda}),
        ("ok", [], [{"kind": "agent_task_terminal"}], {SetupPromptTopic.agenda, SetupPromptTopic.paprika}),
        ("ok", [], [{"kind": "assistant_session_terminal"}], {SetupPromptTopic.agenda, SetupPromptTopic.email_demo}),
        ("ok", [], [{"kind": "model_downloads_started"}], {SetupPromptTopic.agenda, SetupPromptTopic.models}),
        ("I pasted my Anthropic key", [], [], {SetupPromptTopic.agenda, SetupPromptTopic.api_keys}),
    ],
)
def test_a_turn_loads_the_topics_it_is_about(message, goals, outcomes, expected):
    request = _request(message, session_goals=goals, execution_outcomes=outcomes)

    assert select_prompt_topics(request, finalize_mode=False) == frozenset(expected)


def test_a_malformed_goal_or_outcome_never_breaks_topic_selection():
    request = _request("ok", session_goals=[{"id": None, "title": None, "status": None}], execution_outcomes=[{"kind": None}, {}])

    assert select_prompt_topics(request, finalize_mode=False) == frozenset({SetupPromptTopic.agenda})


def test_the_compact_prompt_names_the_topics_it_left_out_and_never_an_app():
    topics = frozenset({SetupPromptTopic.agenda})
    prompt = build_compact_setup_agent_system_prompt(None, topics)

    assert GUIDANCE_TOOL_NAME in prompt
    assert "`models` (" in prompt
    assert "`agenda` (" not in prompt
    for topic in SetupPromptTopic:
        assert "whatsapp" not in build_compact_setup_agent_system_prompt(None, frozenset({topic})).lower()


def test_the_compact_prompt_keeps_original_section_order_and_adds_inventories_only_for_their_topics():
    prompt = build_compact_setup_agent_system_prompt(None, frozenset({SetupPromptTopic.visuals, SetupPromptTopic.menu_bar}))

    assert prompt.index("Setup visuals — show, don't (only) describe:") < prompt.index("Basil menu bar inventory:")
    assert "SETUP VISUALS INVENTORY:" in prompt
    assert "MENU BAR INVENTORY:" in prompt
    assert "SETUP VISUALS INVENTORY:" not in build_compact_setup_agent_system_prompt(None, frozenset())


@pytest.mark.asyncio
async def test_loading_a_topic_returns_its_guidance_once_and_unlocks_its_tools():
    loaded = {SetupPromptTopic.agenda}
    guidance_tool = create_setup_guidance_tool(loaded, None)
    request = SimpleNamespace(tools=_all_tools() + [guidance_tool])
    request.override = lambda **changes: SimpleNamespace(**{**vars(request), **changes})
    middleware = CompactSetupToolMiddleware(phase=SetupAssistantPhase.agent_synthesis, loaded_topics=loaded, finalize_mode=False)
    seen: list[set[str]] = []

    async def handler(offered_request):
        seen.append({tool.name for tool in offered_request.tools})
        return "response"

    await middleware.awrap_model_call(request, handler)
    result = await guidance_tool.ainvoke({"topic": "email_demo"})
    again = await guidance_tool.ainvoke({"topic": "email_demo"})
    await middleware.awrap_model_call(request, handler)

    assert "peek_recent_inbox_emails" not in seen[0]
    assert GUIDANCE_TOOL_NAME in seen[0]
    assert "Dill email setup must be grounded" in result
    assert "already loaded" in again
    assert "peek_recent_inbox_emails" in seen[1]
    assert SetupPromptTopic.email_demo in loaded


@pytest.mark.asyncio
async def test_an_unknown_topic_is_rejected_by_the_tool_arguments():
    guidance_tool = create_setup_guidance_tool(set(), None)

    with pytest.raises(Exception):
        await guidance_tool.ainvoke({"topic": "not_a_topic"})


def test_the_profile_threshold_keeps_unknown_and_large_budgets_on_the_full_profile():
    assert use_compact_profile(None) is False
    assert use_compact_profile(COMPACT_PROFILE_BUDGET_TOKENS) is False
    assert use_compact_profile(COMPACT_PROFILE_BUDGET_TOKENS - 1) is True
    assert use_compact_profile(200_000) is False


@pytest.mark.asyncio
async def test_the_setup_agent_gives_the_recovery_middleware_the_models_real_window():
    class WindowedModel:
        max_tokens = None
        model_name = "windowed"

        async def aresolve_effective_context_window(self):
            return SMALL_WINDOW_TOKENS

    runtime = SetupAgentRuntime()
    selection = SimpleNamespace(model_id="Qwen-qwen35-9b-q4km")

    middleware = await runtime._build_recovery_middleware(WindowedModel(), selection)

    assert middleware.context_window_tokens == SMALL_WINDOW_TOKENS
    assert middleware.prompt_budget_tokens == prompt_budget_tokens(WindowedModel(), SMALL_WINDOW_TOKENS)
    assert use_compact_profile(middleware.prompt_budget_tokens)
    assert middleware.model_label


@pytest.mark.asyncio
async def test_an_unknown_window_gives_the_middleware_no_budget_and_keeps_the_full_profile():
    class UnknownWindowModel:
        max_tokens = None
        model_name = ""

    runtime = SetupAgentRuntime()
    middleware = await runtime._build_recovery_middleware(UnknownWindowModel(), SimpleNamespace(model_id=""))

    assert middleware.prompt_budget_tokens is None
    assert use_compact_profile(middleware.prompt_budget_tokens) is False


class _RecordingModel(GenericFakeChatModel):
    """Answers with one plain message and records what the agent bound and sent."""

    window: int = SMALL_WINDOW_TOKENS
    bound_tool_names: list = []
    sent_system_text: list = []

    async def aresolve_effective_context_window(self):
        return self.window

    def bind_tools(self, tools, **kwargs):
        self.bound_tool_names.append({getattr(tool, "name", None) or tool["function"]["name"] for tool in tools})
        return self

    async def _agenerate(self, messages, stop=None, run_manager=None, **kwargs):
        self.sent_system_text.append("\n".join(str(message.content) for message in messages if message.type == "system"))
        return await super()._agenerate(messages, stop=stop, run_manager=run_manager, **kwargs)


@pytest.mark.asyncio
@pytest.mark.parametrize("window, expects_compact", [(SMALL_WINDOW_TOKENS, True), (262_144, False)])
async def test_the_built_setup_agent_uses_the_profile_the_window_calls_for(window, expects_compact):
    model = _RecordingModel(messages=itertools.repeat(AIMessage(content="Hello there.")), window=window, bound_tool_names=[], sent_system_text=[])
    runtime = SetupAgentRuntime()
    selection = SimpleNamespace(model_id="Qwen-qwen35-9b-q4km", is_local=True)
    runtime.context_catalog_service.resolve_setup_agent_model = lambda *_args: selection

    async def create_model(_selection):
        return model

    runtime._create_setup_langchain_model = create_model
    request = _request("Can Dill draft a reply for me?")

    async def emit(_event):
        return None

    agent = await runtime._build_setup_agent(emit, request)
    await agent.ainvoke({"messages": [HumanMessage(content=request.latest_message)]})

    offered = model.bound_tool_names[0]
    system_text = model.sent_system_text[0]
    assert (GUIDANCE_TOOL_NAME in offered) is expects_compact
    assert ("COMPACT MODE:" in system_text) is expects_compact
    assert ("artifact" in " ".join(offered)) is (not expects_compact)
    assert ("peek_recent_inbox_emails" in offered) is True
    assert ("Model downloads must be grounded" in system_text) is (not expects_compact)
    assert ("Dill email setup must be grounded" in system_text) is True
