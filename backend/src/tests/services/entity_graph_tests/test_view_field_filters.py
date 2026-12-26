"""Field filters in the view query: any built-in or defined field, with relative and absolute dates, plus the model's own validation."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict

import pytest
import pytest_asyncio
from pydantic import ValidationError

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.entity_graph.view_query import GraphRenderPredicate, GraphViewQueryEngine, GraphViewSpec
from api.services.entity_graph.view_field_filters import FieldFilter


def _stamp(days_ago: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days_ago)).strftime("%Y-%m-%dT%H:%M:%S+00:00")


@pytest_asyncio.fixture
async def world(tmp_path):
    ks = SQLiteKnowledgeService(db_path=str(tmp_path / "field_filters.db"))
    repo = ks.entity_graph_repository
    await repo.define_attribute(key="region", label="Region", value_type="text")
    await repo.define_attribute(key="review_on", label="Review on", value_type="date")

    async def topic(name: str, **fields: Any) -> str:
        entity = await repo.upsert_entity(entity_type="topic", display_name=name, canonical_key=f"topic:{name.lower()}", origin="user", actor="user")
        for key, value in fields.items():
            await repo.set_attribute(entity_id=entity["id"], attr_key=key, value=value, origin="user", actor="user")
        return entity["id"]

    ids = {
        "old": await topic("Old Ledger", region="emea", review_on="2026-03-01"),
        "mid": await topic("Mid Ledger", region="apac", review_on="2026-09-15"),
        "new": await topic("Fresh Note"),
    }
    ages = {"old": 100, "mid": 20, "new": 1}
    # Priority, effort, and due date live in the work-state table, which a topic only gets once something sets them, so the fixture writes it directly.
    work_state = {"old": (2, 2, "2026-03-01"), "mid": (4, 4, "2026-09-15"), "new": (5, None, None)}
    with sqlite3.connect(ks.db_path) as conn:
        for key, (priority, effort, due) in work_state.items():
            conn.execute("INSERT INTO entity_work_state (entity_id, priority_num, effort_num, due_at) VALUES (?, ?, ?, ?)", (ids[key], priority, effort, due))
        for key, days in ages.items():
            conn.execute("UPDATE graph_entities SET updated_at = ?, created_at = ? WHERE id = ?", (_stamp(days), _stamp(days + 5), ids[key]))
    return {"ks": ks, "ids": ids}


async def _matching(world: Dict[str, Any], *filters: Dict[str, Any], **spec_fields: Any) -> set[str]:
    names = {value: key for key, value in world["ids"].items()}
    result = await GraphViewQueryEngine(world["ks"].db_path).execute(
        GraphViewSpec(title="Fields", entity_types=["topic"], include_edges=False, field_filters=list(filters), **spec_fields)
    )
    return {names[node["id"]] for node in result["nodes"] if node["id"] in names}


@pytest.mark.asyncio
async def test_activity_older_than_keeps_only_items_untouched_for_that_long(world):
    assert await _matching(world, {"field": "activity", "op": "older_than_days", "value": 60}) == {"old"}
    assert await _matching(world, {"field": "activity", "op": "older_than_days", "value": 10}) == {"old", "mid"}
    assert await _matching(world, {"field": "activity", "op": "within_days", "value": 30}) == {"mid", "new"}


@pytest.mark.asyncio
async def test_activity_and_created_compare_against_a_calendar_day_or_a_timestamp(world):
    cutoff_day = (datetime.now(timezone.utc) - timedelta(days=50)).strftime("%Y-%m-%d")
    assert await _matching(world, {"field": "activity", "op": "lt", "value": cutoff_day}) == {"old"}
    assert await _matching(world, {"field": "activity", "op": "gte", "value": cutoff_day}) == {"mid", "new"}
    assert await _matching(world, {"field": "created", "op": "lte", "value": _stamp(90)}) == {"old"}
    assert await _matching(world, {"field": "created", "op": "within_days", "value": 10}) == {"new"}


@pytest.mark.asyncio
async def test_numbers_and_names_use_the_same_fields_the_sort_does(world):
    assert await _matching(world, {"field": "priority", "op": "gte", "value": 4}) == {"mid", "new"}
    assert await _matching(world, {"field": "priority", "op": "in", "value": [2, 5]}) == {"old", "new"}
    assert await _matching(world, {"field": "due", "op": "lt", "value": "2026-06-01"}) == {"old"}
    assert await _matching(world, {"field": "name", "op": "contains", "value": "LEDGER"}) == {"old", "mid"}
    assert await _matching(world, {"field": "name", "op": "neq", "value": "fresh note"}) == {"old", "mid"}
    assert await _matching(world, {"field": "effort", "op": "missing"}) == {"new"}
    assert await _matching(world, {"field": "effort", "op": "exists"}) == {"old", "mid"}


@pytest.mark.asyncio
async def test_every_filter_must_hold_and_include_missing_keeps_items_without_a_value(world):
    both = [{"field": "activity", "op": "older_than_days", "value": 10}, {"field": "priority", "op": "gte", "value": 3}]
    assert await _matching(world, *both) == {"mid"}
    assert await _matching(world, {"field": "attr:region", "op": "eq", "value": "emea"}) == {"old"}
    assert await _matching(world, {"field": "attr:region", "op": "eq", "value": "emea", "include_missing": True}) == {"old", "new"}


@pytest.mark.asyncio
async def test_defined_fields_take_the_same_conditions_including_relative_dates(world):
    assert await _matching(world, {"field": "attr:review_on", "op": "lt", "value": "2026-06-01"}) == {"old"}
    assert await _matching(world, {"field": "attr:review_on", "op": "within_days", "value": 36000}) == {"old", "mid"}
    assert await _matching(world, {"field": "attr:review_on", "op": "older_than_days", "value": 36000}) == set()
    assert await _matching(world, {"field": "attr:region", "op": "contains", "value": "pa"}) == {"mid"}
    assert await _matching(world, {"field": "attr:region", "op": "missing"}) == {"new"}


@pytest.mark.asyncio
async def test_a_relative_condition_on_a_defined_field_that_is_not_a_date_is_refused(world):
    with pytest.raises(ValueError, match="only applies to date fields"):
        await _matching(world, {"field": "attr:region", "op": "older_than_days", "value": 5})


@pytest.mark.asyncio
async def test_the_focused_item_stays_even_when_it_fails_a_filter(world):
    focal = world["ids"]["new"]
    names = {value: key for key, value in world["ids"].items()}
    result = await GraphViewQueryEngine(world["ks"].db_path).execute(
        GraphViewSpec(
            title="Focus",
            entity_types=["topic"],
            include_edges=False,
            focus_entity_id=focal,
            max_hops=1,
            field_filters=[FieldFilter(field="activity", op="older_than_days", value=60)],
        )
    )
    assert {names[node["id"]] for node in result["nodes"] if node["id"] in names} == {"new"}


@pytest.mark.asyncio
async def test_nodes_carry_when_they_were_created(world):
    result = await GraphViewQueryEngine(world["ks"].db_path).execute(GraphViewSpec(title="Nodes", entity_types=["topic"], include_edges=False))
    created = {node["id"]: node["created_at"] for node in result["nodes"]}
    assert created[world["ids"]["old"]] is not None
    assert created[world["ids"]["old"]] < created[world["ids"]["new"]]


def test_a_filter_that_cannot_be_answered_is_rejected_with_a_reason():
    cases = [
        ({"field": "bogus", "op": "eq", "value": 1}, "is not a field"),
        ({"field": "name", "op": "gt", "value": "a"}, "cannot be compared"),
        ({"field": "priority", "op": "older_than_days", "value": 5}, "only applies to date fields"),
        ({"field": "activity", "op": "older_than_days", "value": 0}, "greater than 0"),
        ({"field": "activity", "op": "lt", "value": "last tuesday"}, "is not a date"),
        ({"field": "priority", "op": "gte", "value": "high"}, "is a number"),
        ({"field": "priority", "op": "gte"}, "needs a value"),
        ({"field": "priority", "op": "contains", "value": "3"}, "only applies to text fields"),
        ({"field": "attr:bad key", "op": "eq", "value": 1}, "is not a field"),
    ]
    for payload, message in cases:
        with pytest.raises(ValidationError, match=message):
            FieldFilter(**payload)


def test_a_render_rule_can_style_items_by_any_field_and_the_spec_round_trips():
    predicate = GraphRenderPredicate(field_matches=[FieldFilter(field="activity", op="older_than_days", value=60)])
    assert predicate.field_matches[0].field == "activity"
    spec = GraphViewSpec(field_filters=[{"field": "due", "op": "lt", "value": "2026-12-01"}])
    assert GraphViewSpec(**spec.model_dump()).field_filters[0].op == "lt"
    with pytest.raises(ValidationError):
        GraphViewSpec(field_filters=[{"field": "activity", "op": "older_than_days", "value": 1}] * 13)


@pytest.mark.asyncio
async def test_the_query_route_answers_400_with_the_reason_for_a_condition_the_data_cannot_satisfy(world, monkeypatch):
    from fastapi import HTTPException

    from api.routes import entity_graph as routes

    monkeypatch.setattr(routes, "get_sqlite_knowledge_service", lambda: world["ks"])
    spec = GraphViewSpec(title="Bad", entity_types=["topic"], field_filters=[{"field": "attr:region", "op": "older_than_days", "value": 30}])
    with pytest.raises(HTTPException) as caught:
        await routes.query_graph_view(spec)
    assert caught.value.status_code == 400
    assert "only applies to date fields" in str(caught.value.detail)
