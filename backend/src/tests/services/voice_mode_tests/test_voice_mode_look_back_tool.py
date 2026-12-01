"""The orchestrator's look_back tool: search by words from any date, list a time range, open one record, and fail honestly."""

import json

import pytest

from api.services.voice_mode.orchestrator import history_tool
from api.services.voice_mode.model_budget import default_voice_budget, voice_budget
from api.services.voice_mode.orchestrator.history_tool import LookBackInput, create_look_back_tool

BUDGET = default_voice_budget()


class FakeService:
    def __init__(self):
        self.calls = []
        self.hits = [
            {"document_id": "meeting:m1", "source_kind": "meeting", "source_id": "m1", "occurred_at": "2026-03-04T15:00:00+00:00", "title": "Pricing call", "excerpt": "We agreed to hold the price " + "x" * 600, "score": 0.9, "score_kind": "hybrid", "metadata": {"secret": "do not forward"}},
        ]
        self.fail = None

    def search(self, request):
        self.calls.append(("search", request))
        if self.fail:
            raise self.fail
        return {"success": True, "action": "search", "count": len(self.hits), "truncated": False, "results": self.hits}

    def browse(self, request):
        self.calls.append(("browse", request))
        return {"success": True, "action": "browse", "count": 1, "events": [{"title": "Standup summary"}]}

    def detail(self, request):
        self.calls.append(("detail", request))
        if request.source_kind == "nope":
            raise KeyError("unknown source kind")
        return {"success": True, "source_kind": request.source_kind, "source_id": request.source_id, "detail": {"title": "Pricing call", "body": "y" * (BUDGET.tool_result_chars + 1000)}}


@pytest.fixture
def service(monkeypatch):
    fake = FakeService()
    refreshed = []

    async def refresh():
        refreshed.append(True)
        return {"ran": True}

    monkeypatch.setattr(history_tool, "get_unified_retrieval_service", lambda: fake)
    monkeypatch.setattr(history_tool, "refresh_memory_stream", refresh)
    fake.refreshed = refreshed
    return fake


async def run(**arguments):
    return json.loads(await create_look_back_tool().coroutine(**arguments))


def raw(**arguments):
    return create_look_back_tool().coroutine(**arguments)


@pytest.mark.asyncio
async def test_a_search_finds_by_words_with_no_date_limit_and_returns_slim_hits(service):
    result = await run(query="pricing decision", source_kinds=["meeting", "bogus"])
    kind, request = service.calls[0]
    assert kind == "search" and request.query == "pricing decision" and request.start is None and request.end is None
    assert request.source_kinds == ["meeting"] and request.mode == "hybrid"
    hit = result["results"][0]
    assert hit["open"] == "meeting:m1" and hit["kind"] == "meeting" and hit["title"] == "Pricing call" and 280 < len(hit["excerpt"]) <= BUDGET.excerpt_chars
    assert "metadata" not in hit and "secret" not in json.dumps(result)


@pytest.mark.asyncio
async def test_a_search_with_no_match_says_so_plainly(service):
    service.hits = []
    result = await run(query="the moon landing")
    assert result["count"] == 0 and "No match" in result["note"]


@pytest.mark.asyncio
async def test_without_words_it_lists_a_time_range_defaulting_to_today(service):
    await run()
    await run(start_time="last_week", end_time="yesterday")
    first, second = service.calls[0][1], service.calls[1][1]
    assert service.calls[0][0] == "browse" and first.start == "today" and first.view == "compact"
    assert second.start == "last_week" and second.end == "yesterday"


@pytest.mark.asyncio
async def test_opening_a_record_reads_it_without_the_transcript_unless_asked_and_is_cut_to_fit(service):
    text = await raw(open="meeting:m1")
    cut = json.loads(text)
    assert len(text) <= BUDGET.tool_result_chars + 200 and cut["cut"] is True and "Cut to fit" in cut["note"] and cut["text"].startswith("{")
    assert service.calls[0][1].sections == ("metadata", "analyses")
    assert (await run(open="meeting:m1", transcript=True))["cut"] is True
    assert service.calls[0][1].source_kind == "meeting" and service.calls[0][1].source_id == "m1"
    assert service.calls[1][1].sections == ("metadata", "analyses", "transcript") and service.calls[1][1].transcript_limit == BUDGET.tool_result_chars // 2


@pytest.mark.asyncio
async def test_opening_needs_both_halves_of_the_reference(service):
    for malformed in ("meeting", "meeting:", ":m1", "  "):
        result = await run(open=malformed)
        assert result["success"] is False and "kind:id" in result["error"]
    assert [call for call in service.calls if call[0] == "detail"] == []


@pytest.mark.asyncio
async def test_listed_events_carry_the_same_open_value_a_search_hit_does(service):
    service.browse = lambda request: {"success": True, "count": 2, "events": [{"title": "Standup", "source_kind": "meeting", "source_id": "m9"}, {"title": "No ids"}]}
    result = await run(start_time="yesterday")
    assert result["events"][0]["open"] == "meeting:m9" and "open" not in result["events"][1]


@pytest.mark.asyncio
async def test_just_finished_refreshes_the_record_first(service):
    await run(query="standup", just_finished=True)
    assert service.refreshed == [True]
    await run(query="standup")
    assert service.refreshed == [True]


@pytest.mark.asyncio
async def test_a_failing_service_or_an_unknown_kind_gives_an_honest_error_without_a_traceback(service):
    service.fail = RuntimeError("database is locked")
    broken = await run(query="pricing")
    unknown = await run(open="nope:x")
    assert broken["success"] is False and "database is locked" not in json.dumps(broken) and "start a task" in broken["error"]
    assert unknown["success"] is False


def test_the_schema_accepts_a_kinds_list_written_as_text_and_rejects_unknown_fields():
    assert LookBackInput.model_validate({"query": "x", "source_kinds": "meeting"}).source_kinds == ["meeting"]
    with pytest.raises(ValueError):
        LookBackInput.model_validate({"query": "x", "bogus": 1})


@pytest.mark.asyncio
@pytest.mark.parametrize("filler", ["the one with the", "uh, the, the thing", "that stuff about it"])
async def test_a_search_for_only_filler_is_refused_before_reaching_the_index(service, filler):
    result = await run(query=filler)
    assert result["success"] is False and "vague" in result["error"]
    assert service.calls == []


@pytest.mark.asyncio
async def test_a_search_with_one_real_word_among_filler_still_runs(service):
    result = await run(query="the one about pricing")
    assert result["success"] is True and service.calls[0][0] == "search"


@pytest.mark.asyncio
async def test_a_model_with_a_large_window_gets_more_records_and_room_than_a_small_one(service):
    from types import SimpleNamespace

    small = voice_budget(SimpleNamespace(context_window=8192, max_output_tokens=2048, max_tokens=2048))
    large = voice_budget(SimpleNamespace(context_window=200000, max_output_tokens=16000, max_tokens=16000))
    assert large.lookup_results > small.lookup_results >= 8 and large.tool_result_chars > small.tool_result_chars >= 4000 and large.excerpt_chars > small.excerpt_chars
    await create_look_back_tool(large).coroutine(query="pricing")
    await create_look_back_tool(small).coroutine(query="pricing")
    assert service.calls[0][1].limit == large.lookup_results and service.calls[1][1].limit == small.lookup_results
