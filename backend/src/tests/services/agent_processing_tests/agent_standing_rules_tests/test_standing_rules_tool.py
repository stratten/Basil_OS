"""Unit tests for the `task_rules` core agent tool and registry integration."""

from __future__ import annotations

import json
import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.agent_processing.lifecycle.execution_graph.service_tooling.tool_family_catalog import (
    CORE_TOOL_NAMES,
)
from api.services.agent_processing.tools.internal_basil_tools.standing_rules_tool import (
    create_standing_rules_tool,
)


@pytest.fixture
def knowledge_service(tmp_path, monkeypatch: pytest.MonkeyPatch):
    ks = SQLiteKnowledgeService(tmp_path / "standing-rules-tool.db")
    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: ks)
    published: list = []

    async def capture(self, message):
        published.append(message)

    monkeypatch.setattr(
        "api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster.AgentTaskEventBroadcaster.broadcast",
        capture,
    )
    ks.published = published
    return ks


@pytest.mark.asyncio
async def test_task_rules_tool_lifecycle_and_protections(knowledge_service, monkeypatch: pytest.MonkeyPatch):
    await knowledge_service.store_agent_task(
        agent_task_id="root-t1",
        original_prompt="Review customer emails",
        transcribed_prompt="Review customer emails",
        status="processing",
    )
    monkeypatch.setattr(
        "api.services.agent_processing.shared.get_current_agent_context",
        lambda: {"agent_task_id": "root-t1", "root_task_id": "root-t1", "user_agent_task": "Review customer emails"},
    )

    assert "task_rules" in CORE_TOOL_NAMES
    tool = create_standing_rules_tool()
    assert tool.name == "task_rules"

    # add requires a reason anchored to the user's explicit standing directive
    missing_reason = json.loads(await tool.ainvoke({"action": "add", "body": "Always sign as Alex."}))
    assert missing_reason["success"] is False
    assert "reason" in missing_reason["error"].lower()

    # add succeeds with reason -> origin='agent_auto', state='active', emits agent_rules_updated
    added = json.loads(
        await tool.ainvoke(
            {
                "action": "add",
                "title": "Sign off",
                "body": "Always sign customer replies as Alex.",
                "reason": "User said: from now on always sign customer replies as Alex.",
            }
        )
    )
    assert added["success"] is True
    assert added["rule"]["origin"] == "agent_auto"
    assert added["rule"]["state"] == "active"
    assert any(event["event_type"] == "agent_rules_updated" for event in knowledge_service.published)

    # agent can refine its own agent_auto rule via short id
    short_id = added["rule"]["id"]
    updated = json.loads(
        await tool.ainvoke(
            {
                "action": "update",
                "rule_id": short_id,
                "body": "Always sign customer replies as Alex from Support.",
            }
        )
    )
    assert updated["success"] is True
    assert "Support" in updated["rule"]["body"]

    # agent cannot update a user-owned chain rule
    session = await knowledge_service.agent_work_session_repository.get_latest_session_for_root("root-t1")
    user_rule = (
        await knowledge_service.agent_standing_rules_repository.create_rule(
            scope="chain",
            session_id=session["id"],
            body="Never CC sales.",
            origin="user",
            state="active",
            actor="user",
        )
    )["rule"]
    denied = json.loads(
        await tool.ainvoke(
            {
                "action": "update",
                "rule_id": user_rule["id"][:8],
                "body": "CC sales on Mondays.",
            }
        )
    )
    assert denied["success"] is False
    assert "cannot be modified" in denied["error"]

    # suggest drafts an inactive chain rule
    suggested = json.loads(
        await tool.ainvoke(
            {
                "action": "suggest",
                "title": "Bullet summaries",
                "body": "Summarize each thread in three bullets.",
                "reason": "Helpful recurring format for inbox triage.",
            }
        )
    )
    assert suggested["success"] is True
    assert suggested["rule"]["scope"] == "chain"
    assert suggested["rule"]["state"] == "suggested"

    # propose_promotion creates an inactive suggested global rule (never auto-active)
    promoted = json.loads(
        await tool.ainvoke(
            {
                "action": "propose_promotion",
                "rule_id": short_id,
                "reason": "Applies across all customer email tasks.",
            }
        )
    )
    assert promoted["success"] is True
    assert promoted["rule"]["scope"] == "global"
    assert promoted["rule"]["state"] == "suggested"
    assert promoted["rule"]["origin"] == "agent_suggested"

    # list returns both chain and global rules
    listed = json.loads(await tool.ainvoke({"action": "list"}))
    assert listed["success"] is True
    assert len(listed["chain_rules"]) == 3
    assert len(listed["global_rules"]) == 1
    assert listed["counts"]["chain_active"] == 2
    assert listed["counts"]["chain_suggested"] == 1
    assert listed["counts"]["global_suggested"] == 1


def test_task_rules_descriptions_exclude_product_specs_and_implementation_work():
    from api.core.models.reasoning.model_runtime_profile import TOOL_RENDERING_SLIM_SCHEMA

    class _SlimProfile:
        tool_rendering = TOOL_RENDERING_SLIM_SCHEMA

    full_desc = create_standing_rules_tool().description.lower()
    slim_desc = create_standing_rules_tool(profile=_SlimProfile()).description.lower()

    assert len(slim_desc) < len(full_desc)
    assert "product requirements" in full_desc and "not an agent standing rule" in full_desc
    assert "product/code/domain requirements" in slim_desc
    assert "one-off" in full_desc and "one-off" in slim_desc
