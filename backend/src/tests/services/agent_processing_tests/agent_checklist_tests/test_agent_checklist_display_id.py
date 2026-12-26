"""The agent is shown item ids with a prefix and may send the prefixed, bare, or full form back."""

import pytest

from api.services.agent_processing.lifecycle.runtime.agent_checklist_ids import ITEM_ID_PREFIX, strip_item_id_prefix
from api.services.agent_processing.lifecycle.runtime.agent_checklist_prompt import short_id
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService, ChecklistError

FULL = "3debdfcb-1111-2222-3333-444444444444"


def test_the_id_shown_to_the_model_carries_the_prefix():
    assert short_id(FULL) == "item-3debdfcb"
    assert short_id(FULL).startswith(ITEM_ID_PREFIX)


@pytest.mark.parametrize("form", ["item-3debdfcb", "ITEM-3debdfcb", "3debdfcb", FULL, f"item-{FULL}"])
def test_every_form_strips_to_something_that_starts_the_full_id(form):
    assert FULL.startswith(strip_item_id_prefix(form))


def test_a_blank_or_prefix_only_reference_strips_to_nothing_usable():
    assert strip_item_id_prefix("") == ""
    assert strip_item_id_prefix("item-") == ""


@pytest.mark.asyncio
async def test_resolve_item_accepts_the_prefixed_bare_and_full_forms_and_names_a_missing_one():
    items = [{"id": FULL, "title": "Confirm the venue", "status": "pending"}]
    service = AgentChecklistService.__new__(AgentChecklistService)
    for form in ("item-3debdfcb", "3debdfcb", FULL, f"item-{FULL}"):
        assert (await service.resolve_item("session", form, candidates=items))["id"] == FULL
    with pytest.raises(ChecklistError, match="No checklist item matches"):
        await service.resolve_item("session", "item-deadbeef", candidates=items)
