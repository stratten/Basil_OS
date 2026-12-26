"""Field filters in the view query: typed comparisons, entity_ref links, missing and exists, and the values route's data."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

import pytest
import pytest_asyncio

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.attribute_filter_sql import attribute_filter_clause
from api.services.entity_graph.attribute_values import get_attribute_values
from api.services.entity_graph.view_query import AttributeFilter, GraphViewQueryEngine, GraphViewSpec


@pytest_asyncio.fixture
async def world(tmp_path):
    ks = SQLiteKnowledgeService(db_path=str(tmp_path / "attribute_filters.db"))
    repo = ks.entity_graph_repository
    await repo.define_entity_type(type_key="account", label="Account", plural_label="Accounts", is_hub=True)
    await repo.define_attribute(key="region", label="Region", value_type="text")
    await repo.define_attribute(key="score", label="Score", value_type="number")
    await repo.define_attribute(key="review_on", label="Review on", value_type="date")
    await repo.define_attribute(key="billable", label="Billable", value_type="boolean")
    await repo.define_attribute(key="stage", label="Stage", value_type="enum", enum_values=["draft", "final"])
    await repo.define_attribute(key="account", label="Account", value_type="entity_ref", target_entity_type="account")

    acme = await repo.upsert_entity(entity_type="account", display_name="Acme", canonical_key="account:acme", origin="user", actor="user")
    beta = await repo.upsert_entity(entity_type="account", display_name="Beta", canonical_key="account:beta", origin="user", actor="user")

    async def topic(name: str, **fields: Any) -> str:
        entity = await repo.upsert_entity(entity_type="topic", display_name=name, canonical_key=f"topic:{name.lower()}", origin="user", actor="user")
        for key, value in fields.items():
            await repo.set_attribute(entity_id=entity["id"], attr_key=key, value=value, origin="user", actor="user")
        return entity["id"]

    ids = {
        "one": await topic("One", region="emea", score=3, review_on="2026-03-01", billable=True, stage="draft", account=acme["id"]),
        "two": await topic("Two", region="apac", score=8, review_on="2026-09-15T10:00:00", billable=False, stage="final", account=beta["id"]),
        "three": await topic("Three"),
    }
    return {"ks": ks, "ids": ids, "acme": acme["id"], "beta": beta["id"]}


async def _matching(world: Dict[str, Any], *filters: AttributeFilter) -> set[str]:
    names = {value: key for key, value in world["ids"].items()}
    result = await GraphViewQueryEngine(world["ks"].db_path).execute(
        GraphViewSpec(title="Fields", entity_types=["topic"], include_edges=False, attribute_filters=list(filters))
    )
    return {names[node["id"]] for node in result["nodes"] if node["id"] in names}


@pytest.mark.asyncio
async def test_text_and_enum_eq_in_neq(world):
    assert await _matching(world, AttributeFilter(key="region", op="eq", value="emea")) == {"one"}
    assert await _matching(world, AttributeFilter(key="stage", op="in", value=["draft", "final"])) == {"one", "two"}
    assert await _matching(world, AttributeFilter(key="region", op="neq", value="emea")) == {"two"}


@pytest.mark.asyncio
async def test_number_eq_in_and_range(world):
    assert await _matching(world, AttributeFilter(key="score", op="eq", value=8)) == {"two"}
    assert await _matching(world, AttributeFilter(key="score", op="in", value=[3, 8])) == {"one", "two"}
    assert await _matching(world, AttributeFilter(key="score", op="gte", value=5)) == {"two"}


@pytest.mark.asyncio
async def test_date_matches_on_the_calendar_day_even_with_a_time(world):
    assert await _matching(world, AttributeFilter(key="review_on", op="eq", value="2026-09-15")) == {"two"}
    assert await _matching(world, AttributeFilter(key="review_on", op="lt", value="2026-06-01")) == {"one"}


@pytest.mark.asyncio
async def test_boolean_accepts_true_false_values(world):
    assert await _matching(world, AttributeFilter(key="billable", op="eq", value=True)) == {"one"}
    assert await _matching(world, AttributeFilter(key="billable", op="in", value=[False])) == {"two"}


@pytest.mark.asyncio
async def test_entity_ref_filters_on_the_linked_record(world):
    assert await _matching(world, AttributeFilter(key="account", op="in", value=[world["acme"]])) == {"one"}
    assert await _matching(world, AttributeFilter(key="account", op="eq", value=world["beta"])) == {"two"}
    assert await _matching(world, AttributeFilter(key="account", op="neq", value=world["acme"])) == {"two", "three"}


@pytest.mark.asyncio
async def test_missing_and_exists_and_include_missing(world):
    assert await _matching(world, AttributeFilter(key="region", op="missing")) == {"three"}
    assert await _matching(world, AttributeFilter(key="region", op="exists")) == {"one", "two"}
    assert await _matching(world, AttributeFilter(key="account", op="missing")) == {"three"}
    assert await _matching(world, AttributeFilter(key="account", op="exists")) == {"one", "two"}
    assert await _matching(world, AttributeFilter(key="region", op="in", value=["emea"], include_missing=True)) == {"one", "three"}
    assert await _matching(world, AttributeFilter(key="account", op="in", value=[world["beta"]], include_missing=True)) == {"two", "three"}


@pytest.mark.asyncio
async def test_removed_link_stops_matching(world):
    await world["ks"].entity_graph_repository.delete_entity_attribute(entity_id=world["ids"]["one"], attr_key="account")
    assert await _matching(world, AttributeFilter(key="account", op="in", value=[world["acme"]])) == set()
    assert await _matching(world, AttributeFilter(key="account", op="missing")) == {"one", "three"}


@pytest.mark.asyncio
async def test_filters_combine_and_an_empty_in_list_matches_nothing(world):
    assert await _matching(world, AttributeFilter(key="region", op="eq", value="emea"), AttributeFilter(key="score", op="gte", value=5)) == set()
    assert await _matching(world, AttributeFilter(key="region", op="in", value=[])) == set()


@pytest.mark.asyncio
async def test_an_unknown_key_behaves_as_text_and_special_characters_are_bound(world):
    assert await _matching(world, AttributeFilter(key="no_such_field", op="eq", value="x")) == set()
    assert await _matching(world, AttributeFilter(key="region", op="eq", value="emea' OR '1'='1")) == set()


def test_clause_builder_can_filter_on_a_different_entity_expression():
    sql, params = attribute_filter_clause(key="region", op="eq", value="emea", value_type="text", entity_id_sql="ge.id")
    assert "a.entity_id = ge.id" in sql
    assert params == ["region", "emea"]


@pytest.mark.asyncio
async def test_attribute_values_lists_distinct_values_with_counts(world):
    db = world["ks"].db_path
    regions = await get_attribute_values(db, "region")
    assert regions["value_type"] == "text"
    assert [(item["value"], item["count"]) for item in regions["values"]] == [("apac", 1), ("emea", 1)]
    accounts = await get_attribute_values(db, "account", ["topic"])
    assert accounts["value_type"] == "entity_ref"
    assert sorted((item["label"], item["count"]) for item in accounts["values"]) == [("Acme", 1), ("Beta", 1)]
    assert all(item["recent_at"] for item in accounts["values"])
    flags = await get_attribute_values(db, "billable")
    assert {item["label"] for item in flags["values"]} == {"Yes", "No"}
    scoped_out = await get_attribute_values(db, "region", ["meeting"])
    assert scoped_out["values"] == []


@pytest.mark.asyncio
async def test_entity_ref_values_come_most_recently_active_first(world):
    import sqlite3

    db = world["ks"].db_path
    with sqlite3.connect(db) as conn:
        conn.execute("UPDATE graph_entities SET updated_at = '2026-01-01 00:00:00' WHERE id = ?", (world["ids"]["one"],))
        conn.execute("UPDATE graph_entities SET updated_at = '2026-12-01 00:00:00' WHERE id = ?", (world["ids"]["two"],))
    accounts = await get_attribute_values(db, "account", ["topic"])
    assert [item["label"] for item in accounts["values"]] == ["Beta", "Acme"]
    with sqlite3.connect(db) as conn:
        conn.execute("UPDATE graph_entities SET updated_at = '2027-01-01 00:00:00' WHERE id = ?", (world["ids"]["one"],))
    accounts = await get_attribute_values(db, "account", ["topic"])
    assert [item["label"] for item in accounts["values"]] == ["Acme", "Beta"]


@pytest.mark.asyncio
async def test_a_comparison_or_contains_combines_with_no_value(world):
    # Score 3 and 8 are set; "Three" has no score. "More than 5, or no value" keeps Two and Three.
    assert await _matching(world, AttributeFilter(key="score", op="gt", value=5, include_missing=True)) == {"two", "three"}
    assert await _matching(world, AttributeFilter(key="region", op="contains", value="mea", include_missing=True)) == {"one", "three"}
    # A range is two filters that both allow the missing value, so it still reads as "in range, or no value".
    assert await _matching(
        world,
        AttributeFilter(key="score", op="gte", value=4, include_missing=True),
        AttributeFilter(key="score", op="lte", value=9, include_missing=True),
    ) == {"two", "three"}
