"""Route contract for checklist decisions: stage, unstage, submit with composed messages, and revert."""

from __future__ import annotations

import asyncio

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.dependencies import get_sqlite_knowledge_service
from api.routes.agent_tasks import router as agent_task_router
from api.services.agent_processing.lifecycle.execution_graph.run_note_limits import (
    limits_for_budget,
    remember_prompt_budget,
    reset_note_budgets_for_tests,
)
from api.services.agent_processing.lifecycle.runtime.agent_checklist_decision_messages import (
    MAX_BLOCK_CHARS,
    decision_block,
    fit_decision_message,
)
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService

CONTEXT = {"agent_task_id": "root-1", "root_task_id": "root-1"}
YES_NO = {"prompt": "Send this reply to Dana?", "input_type": "yes_no", "details_markdown": "Hi Dana, Thursday works."}
BASE = "/api/v1/agent-tasks/root-1/checklist"


@pytest.fixture(autouse=True)
def _forget_run_budgets():
    reset_note_budgets_for_tests()
    yield
    reset_note_budgets_for_tests()


@pytest.fixture
def env(tmp_path, monkeypatch):
    service = SQLiteKnowledgeService(tmp_path / "knowledge.db")
    asyncio.run(service.store_agent_task(agent_task_id="root-1", original_prompt="Inbox", transcribed_prompt="Inbox", status="processing"))

    async def capture(self, message):
        return None

    monkeypatch.setattr(
        "api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster.AgentTaskEventBroadcaster.broadcast", capture
    )
    app = FastAPI()
    app.include_router(agent_task_router)
    app.dependency_overrides[get_sqlite_knowledge_service] = lambda: service
    return TestClient(app), service


def _propose(service, title, proposal=None):
    checklist = AgentChecklistService(service)
    result = asyncio.run(checklist.model_add(CONTEXT, title=title, proposal=proposal or YES_NO))
    return result["item"]["id"]


def _full_item(client, short_id):
    items = client.get(BASE).json()["items"]
    return next(item for item in items if item["id"].startswith(short_id.removeprefix("item-")))


def _stage(client, item, answer, revision=1, **extra):
    return client.put(f"{BASE}/items/{item['id']}/decision", json={"proposal_revision": revision, "answer": answer, **extra})


def test_stage_unstage_and_the_checklist_payload_carries_proposal_and_decision(env):
    client, service = env
    item = _full_item(client, _propose(service, "Reply to Dana"))
    assert item["proposal"]["prompt"] == "Send this reply to Dana?" and item["decision"] is None

    staged = _stage(client, item, {"selected": ["yes"]})
    assert staged.status_code == 200
    assert staged.json()["item"]["decision"]["state"] == "staged"
    assert staged.json()["item"]["decision"]["answer"]["selected"] == ["Yes"]

    removed = client.delete(f"{BASE}/items/{item['id']}/decision")
    assert removed.status_code == 200 and removed.json()["changed"] is True and removed.json()["item"]["decision"] is None
    assert client.delete(f"{BASE}/items/{item['id']}/decision").json()["changed"] is False


def test_stage_rejections_use_the_right_status_codes(env):
    client, service = env
    item = _full_item(client, _propose(service, "Reply to Dana"))

    invalid = _stage(client, item, {"selected": ["Maybe"]})
    stale = _stage(client, item, {"selected": ["Yes"]}, revision=7)
    missing = client.put(f"{BASE}/items/does-not-exist/decision", json={"proposal_revision": 1, "answer": {"selected": ["Yes"]}})
    malformed = client.put(f"{BASE}/items/{item['id']}/decision", json={"answer": {"selected": ["Yes"]}})
    unknown_task = client.put("/api/v1/agent-tasks/nope/checklist/items/x/decision", json={"proposal_revision": 1, "answer": {}})

    assert invalid.status_code == 422
    assert stale.status_code == 409 and stale.json()["current"]["id"] == item["id"]
    assert missing.status_code == 404
    assert malformed.status_code == 422
    assert unknown_task.status_code == 404
    assert _full_item(client, item["id"])["decision"] is None


def test_submit_returns_self_contained_messages_and_marks_decisions_submitted(env):
    client, service = env
    first = _full_item(client, _propose(service, "Reply to Dana"))
    second = _full_item(client, _propose(service, "Archive newsletter", {"prompt": "Archive it?"}))
    _stage(client, first, {"selected": ["Yes"]})
    _stage(client, second, {"selected": ["No"]})

    submitted = client.post(f"{BASE}/decisions/submit", json={"item_ids": [first["id"], second["id"], "missing-id"]})

    body = submitted.json()
    assert submitted.status_code == 200 and len(body["messages"]) == 1
    text = body["messages"][0]["text"]
    assert "Reply to Dana" in text and "Send this reply to Dana?" in text and "My answer: Yes" in text
    assert "Hi Dana, Thursday works." in text and "Archive newsletter" in text and "My answer: No" in text
    assert body["messages"][0]["item_ids"] == [first["id"], second["id"]]
    assert body["skipped"] == [{"item_id": "missing-id", "reason": "not_found"}]
    assert _full_item(client, first["id"])["decision"]["state"] == "submitted"

    again = client.post(f"{BASE}/decisions/submit", json={"item_ids": [first["id"]]}).json()
    assert again["messages"] == [] and again["skipped"] == [{"item_id": first["id"], "reason": "already_submitted"}]


def test_revert_returns_submitted_decisions_to_staged_and_a_new_proposal_drops_a_staged_one_from_submit(env):
    client, service = env
    item = _full_item(client, _propose(service, "Reply to Dana"))
    _stage(client, item, {"selected": ["Yes"]})
    client.post(f"{BASE}/decisions/submit", json={"item_ids": [item["id"]]})

    reverted = client.post(f"{BASE}/decisions/revert", json={"item_ids": [item["id"], item["id"]]}).json()
    assert reverted["reverted"] == [item["id"]]
    assert _full_item(client, item["id"])["decision"]["state"] == "staged"
    assert client.post(f"{BASE}/decisions/revert", json={"item_ids": [item["id"]]}).json()["skipped"] == [
        {"item_id": item["id"], "reason": "not_submitted"}
    ]

    asyncio.run(AgentChecklistService(service).model_update(CONTEXT, item=item["id"][:8], changes={}, proposal={"prompt": "Send the short reply?"}))
    after = client.post(f"{BASE}/decisions/submit", json={"item_ids": [item["id"]]}).json()
    assert after["messages"] == [] and after["skipped"] == [{"item_id": item["id"], "reason": "replaced"}]


def test_submit_and_revert_reject_empty_and_oversized_item_lists(env):
    client, _service = env

    assert client.post(f"{BASE}/decisions/submit", json={"item_ids": []}).status_code == 422
    assert client.post(f"{BASE}/decisions/revert", json={"item_ids": [str(number) for number in range(201)]}).status_code == 422
    assert client.post(f"{BASE}/decisions/submit", json={"item_ids": ["x"]}).status_code == 404


def _decided(number, details="", answer_text="Yes", typed=""):
    return {
        "id": f"{number:08d}-aaaa", "title": f"Item {number}",
        "proposal": {"prompt": f"Question {number}?", "details_markdown": details},
        "decision": {"answer": {"selected": [answer_text] if answer_text else [], "text": typed}},
    }


def test_the_message_keeps_the_layout_the_transcript_reads_back_into_cards():
    chosen = _decided(1, details="Hi Dana,\n\nThursday works.", answer_text="Yes", typed="Make it warmer.\n\nKeep it short.")
    typed_only = _decided(2, answer_text="", typed="Friday")
    nothing = _decided(3, answer_text="", typed="")
    many = _decided(4)
    many["decision"]["answer"]["selected"] = ["A", "B"]

    text = fit_decision_message([chosen, typed_only, nothing, many], 250_000).message["text"]

    # The web component reads these exact labels, and the opening sentence, in components/interaction/decisionsMessage.ts.
    assert text.startswith("These are my decisions on the proposals you attached to checklist items.")
    assert "Item item-00000001: Item 1\nYour question: Question 1?\nMy answer: Yes\nIn my own words: Make it warmer.\n\nKeep it short.\nWhat you proposed:\nHi Dana,\n\nThursday works." in text
    assert "Item item-00000002: Item 2\nYour question: Question 2?\nIn my own words: Friday" in text
    assert "Item item-00000003: Item 3\nYour question: Question 3?\nMy answer: (no answer)" in text
    assert "Item item-00000004: Item 4\nYour question: Question 4?\nMy answer: A; B" in text


def test_every_decision_goes_in_one_message_when_the_model_has_room():
    items = [_decided(number, details="Hi there, " + "a drafted reply. " * 150) for number in range(16)]

    fit = fit_decision_message(items, 250_000)

    assert fit.fitted_ids == [item["id"] for item in items]
    assert fit.deferred_ids == [] and fit.too_large_ids == []
    assert all(item["proposal"]["details_markdown"][:40] in fit.message["text"] for item in items)


def test_decisions_that_do_not_fit_are_held_back_in_order_and_a_smaller_later_one_still_fits():
    big = [_decided(number, typed="t" * 700) for number in range(3)]
    small = _decided(9)

    fit = fit_decision_message([big[0], big[1], big[2], small], 2200)

    assert len(fit.message["text"]) <= 2200
    assert fit.fitted_ids == [big[0]["id"], big[1]["id"], small["id"]]
    assert fit.deferred_ids == [big[2]["id"]] and fit.too_large_ids == []


def test_a_draft_is_shortened_before_a_decision_is_held_back():
    first = _decided(1, details="x" * 5000)
    second = _decided(2, details="y" * 5000)

    fit = fit_decision_message([first, second], 3000)

    assert fit.fitted_ids == [first["id"], second["id"]]
    assert len(fit.message["text"]) <= 3000
    assert "The rest of this proposal is not repeated here." in fit.message["text"]


def test_a_decision_too_large_for_the_model_alone_is_named_and_the_rest_still_go():
    huge = _decided(1, typed="z" * 4000)
    small = _decided(2)

    fit = fit_decision_message([huge, small], 1500)

    assert fit.too_large_ids == [huge["id"]]
    assert fit.fitted_ids == [small["id"]] and fit.deferred_ids == []
    assert "z" * 100 not in fit.message["text"]


def test_an_oversized_draft_is_shortened_but_the_users_answer_is_never_cut():
    typed = "My own answer. " * 260
    item = _decided(1, details="x" * 20000, typed=typed)

    block = decision_block(item)

    assert len(block) <= MAX_BLOCK_CHARS
    assert "The rest of this proposal is not repeated here." in block
    assert typed.strip() in block


def test_the_longest_possible_answer_still_fits_with_almost_none_of_the_draft():
    item = _decided(1, details="x" * 20000, typed="z" * 4000)
    item["title"] = "T" * 500
    item["proposal"]["prompt"] = "Q" * 600
    item["decision"]["answer"]["selected"] = ["o" * 120] * 20

    block = decision_block(item)

    assert len(block) <= MAX_BLOCK_CHARS
    assert block.count("z") == 4000
    assert block.count("o") >= 20 * 120


def test_a_single_decision_keeps_a_plain_header_and_no_decisions_make_no_message():
    assert fit_decision_message([], 10_000).message is None
    only = fit_decision_message([_decided(1)], 10_000).message
    assert "message 1 of" not in only["text"] and "What you proposed" not in only["text"]


def _staged_items(client, service, count, typed="", prefix="Item"):
    items = []
    for number in range(count):
        item = _full_item(client, _propose(service, f"{prefix} {number}"))
        _stage(client, item, {"selected": [] if typed else ["Yes"], "text": typed})
        items.append(item)
    return items


def test_submit_sends_what_fits_and_leaves_the_rest_staged_to_send_next_time(env):
    client, service = env
    remember_prompt_budget(["root-1"], 2000)
    limit = limits_for_budget(2000).max_chars
    items = _staged_items(client, service, 4, typed="t" * 400)

    first = client.post(f"{BASE}/decisions/submit", json={"item_ids": [item["id"] for item in items]}).json()

    sent = first["messages"][0]["item_ids"]
    assert 0 < len(sent) < 4 and len(first["messages"][0]["text"]) <= limit and first["limit_chars"] == limit
    assert sent == [item["id"] for item in items[: len(sent)]]
    left = [item["id"] for item in items[len(sent):]]
    assert first["skipped"] == [{"item_id": item_id, "reason": "over_budget"} for item_id in left]
    assert [_full_item(client, item_id)["decision"]["state"] for item_id in sent] == ["submitted"] * len(sent)
    assert [_full_item(client, item_id)["decision"]["state"] for item_id in left] == ["staged"] * len(left)
    assert all(_full_item(client, item_id)["decision"]["answer"]["text"] == "t" * 400 for item_id in left)

    second = client.post(f"{BASE}/decisions/submit", json={"item_ids": left}).json()
    assert second["messages"] and second["messages"][0]["item_ids"][0] == left[0]


def test_submit_names_a_decision_too_large_for_the_model_and_keeps_its_answer_staged(env):
    client, service = env
    remember_prompt_budget(["root-1"], 2000)
    huge = _staged_items(client, service, 1, typed="z" * 3000, prefix="Huge")[0]
    small = _staged_items(client, service, 1, prefix="Small")[0]

    body = client.post(f"{BASE}/decisions/submit", json={"item_ids": [huge["id"], small["id"]]}).json()

    assert body["messages"][0]["item_ids"] == [small["id"]]
    assert body["skipped"] == [{"item_id": huge["id"], "reason": "too_large"}]
    kept = _full_item(client, huge["id"])["decision"]
    assert kept["state"] == "staged" and kept["answer"]["text"] == "z" * 3000


def test_a_run_with_a_large_window_takes_every_staged_decision_in_one_message(env):
    client, service = env
    remember_prompt_budget(["root-1"], 900_000)
    items = _staged_items(client, service, 16, typed="a considered answer " * 20)

    body = client.post(f"{BASE}/decisions/submit", json={"item_ids": [item["id"] for item in items]}).json()

    assert len(body["messages"]) == 1 and body["messages"][0]["item_ids"] == [item["id"] for item in items]
    assert body["skipped"] == []


def test_decision_message_intro_requires_reading_all_decisions_together_and_keeps_transcript_prefix(env):
    client, service = env
    item = _full_item(client, _propose(service, "Update CloudFirst entry"))
    _stage(client, item, {"selected": ["Yes"], "text": "Confirm nothing is invoiced first."})

    body = client.post(f"{BASE}/decisions/submit", json={"item_ids": [item["id"]]}).json()
    text = body["messages"][0]["text"]
    intro, _, _rest = text.partition("\n\n")

    assert intro.startswith("These are my decisions on the proposals you attached to checklist items.")
    assert "\n\n" not in intro
    assert "Read ALL decisions together before acting" in intro
    assert "precondition or stop-gate that supersedes earlier items" in intro
    assert "never from a suppressed or failed query" in intro
