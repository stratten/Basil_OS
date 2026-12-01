import pytest

from api.services.voice_mode.supervision import (
    DIGEST_QUIET_SECONDS,
    NEXT_PAUSE_QUIET_SECONDS,
    STALE_DIGEST_SECONDS,
    STALE_NEXT_PAUSE_SECONDS,
    Conditions,
    SupervisionEvent,
    SupervisionFeed,
    classify,
    is_ready,
    summarize,
)


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def calm(quiet=60.0, **overrides):
    values = {"suspended": False, "engaged": False, "turn_in_flight": False, "speaking": False, "quiet_seconds": quiet}
    values.update(overrides)
    return Conditions(**values)


def event(task_id, kind="completed", urgency="next_pause", at=1000.0, text=None, title=None):
    return SupervisionEvent(task_id, title or f"Task {task_id}", kind, at, urgency, text)


@pytest.mark.parametrize(
    "kind,promised,focused,speaks,expected",
    [
        ("needs_input", False, False, True, "now"),
        ("needs_input", True, True, False, "silent"),
        ("completed", True, False, True, "next_pause"),
        ("failed", True, False, True, "next_pause"),
        ("completed", False, True, True, "next_pause"),
        ("completed", False, False, True, "digest"),
        ("failed", False, False, True, "digest"),
        ("completed", False, True, False, "silent"),
        ("completed", False, False, False, "silent"),
        ("completed", True, False, False, "next_pause"),
    ],
)
def test_urgency_follows_what_the_person_asked_for(kind, promised, focused, speaks, expected):
    assert classify(kind, promised=promised, focused=focused, speaks_completions=speaks) == expected


def test_nothing_is_spoken_while_a_meeting_has_the_session_suspended():
    for urgency in ("now", "next_pause", "digest"):
        assert is_ready(urgency, calm(), pending_digest=9) is True
        assert is_ready(urgency, calm(suspended=True), pending_digest=9) is False


def test_silent_events_are_never_ready():
    assert is_ready("silent", calm()) is False


def test_a_person_who_must_be_told_is_told_even_in_the_middle_of_a_conversation():
    busy = calm(quiet=0.0, engaged=True, turn_in_flight=True, speaking=True)
    assert is_ready("now", busy) is True


@pytest.mark.parametrize("overrides", [{"engaged": True}, {"turn_in_flight": True}, {"speaking": True}, {"quiet": NEXT_PAUSE_QUIET_SECONDS - 0.1}])
def test_a_pause_is_not_a_pause_while_the_person_is_busy(overrides):
    assert is_ready("next_pause", calm(**overrides)) is False
    assert is_ready("next_pause", calm(NEXT_PAUSE_QUIET_SECONDS)) is True


def test_a_digest_waits_for_a_long_quiet_unless_several_have_piled_up():
    assert is_ready("digest", calm(NEXT_PAUSE_QUIET_SECONDS), pending_digest=1) is False
    assert is_ready("digest", calm(DIGEST_QUIET_SECONDS - 0.1), pending_digest=2) is False
    assert is_ready("digest", calm(DIGEST_QUIET_SECONDS), pending_digest=1) is True
    assert is_ready("digest", calm(NEXT_PAUSE_QUIET_SECONDS), pending_digest=3) is True
    assert is_ready("digest", calm(NEXT_PAUSE_QUIET_SECONDS, engaged=True), pending_digest=3) is False


def test_several_tasks_become_one_sentence_built_only_from_titles():
    events = [event("a", title="Report"), event("b", title="Budget"), event("c", kind="failed", title="Export")]
    assert summarize(events, opening="Update:") == "Update: Report and Budget have finished and Export didn't complete."
    assert summarize([event("a", title="Report")], opening="Update:") == "Update: Report has finished."
    assert summarize([event("a", kind="failed", title="Export")], opening="Update:") == "Update: Export didn't complete."


def test_a_long_list_is_shortened_and_repeated_titles_are_said_once():
    many = [event(str(index), title=f"Task {index}") for index in range(6)]
    assert summarize(many, opening="Update:") == "Update: Task 0, Task 1, Task 2, and 3 more have finished."
    twice = [event("a", title="Report"), event("b", title="Report")]
    assert summarize(twice, opening="Update:") == "Update: Report has finished."
    assert summarize([], opening="Update:") == ""


def test_a_newer_event_for_the_same_task_and_kind_replaces_the_older_one():
    feed = SupervisionFeed(Clock())
    feed.submit(event("a", text="old"))
    feed.submit(event("a", text="new"))
    feed.submit(event("a", kind="failed", text="failed"))
    assert sorted(item.text for item in feed.pending) == ["failed", "new"]


def test_a_task_that_needs_input_is_spoken_at_once_and_alone():
    feed = SupervisionFeed(Clock())
    feed.submit(event("a", kind="needs_input", urgency="now", text="Report needs your input."))
    feed.submit(event("b", text="Budget is done."))
    out = feed.collect(calm(quiet=0.0, engaged=True))
    assert [item.text for item in out] == ["Report needs your input."] and [item.task_id for item in feed.pending] == ["b"]


def test_one_promised_task_is_reported_with_its_own_words_at_the_next_pause():
    feed = SupervisionFeed(Clock())
    feed.submit(event("a", text="Report is summarized."))
    assert feed.collect(calm(quiet=1.0)) == []
    out = feed.collect(calm(quiet=NEXT_PAUSE_QUIET_SECONDS))
    assert [item.text for item in out] == ["Report is summarized."] and feed.pending == []


def test_two_promised_tasks_finishing_together_are_one_update():
    feed = SupervisionFeed(Clock())
    feed.submit(event("a", text="A is summarized.", title="Report"))
    feed.submit(event("b", text="B is summarized.", title="Budget"))
    out = feed.collect(calm())
    assert [item.text for item in out] == ["Update: Report and Budget have finished."] and len(out[0].events) == 2


def test_a_digest_is_spoken_after_a_long_quiet_and_opens_with_while_you_were_busy():
    feed = SupervisionFeed(Clock())
    feed.submit(event("a", urgency="digest", title="Report"))
    assert feed.collect(calm(quiet=DIGEST_QUIET_SECONDS - 1)) == []
    out = feed.collect(calm(quiet=DIGEST_QUIET_SECONDS))
    assert [item.text for item in out] == ["While you were busy, Report has finished."]


def test_a_promised_task_and_a_digest_task_are_reported_together_when_both_are_ready():
    feed = SupervisionFeed(Clock())
    feed.submit(event("a", urgency="next_pause", text="A.", title="Report"))
    feed.submit(event("b", urgency="digest", title="Budget"))
    out = feed.collect(calm(quiet=DIGEST_QUIET_SECONDS))
    assert [item.text for item in out] == ["While you were busy, Report and Budget have finished."]


def test_resuming_from_a_meeting_demotes_finished_work_and_still_delivers_the_question_first():
    clock = Clock()
    feed = SupervisionFeed(clock)
    feed.submit(event("a", text="A.", title="Report", at=clock()))
    feed.submit(event("q", kind="needs_input", urgency="now", text="Budget needs your input.", at=clock()))
    assert feed.collect(calm(suspended=True)) == []
    out = feed.collect(calm(quiet=NEXT_PAUSE_QUIET_SECONDS))
    assert [item.text for item in out] == ["Budget needs your input."]
    assert [(item.task_id, item.urgency) for item in feed.pending] == [("a", "digest")]
    assert [item.text for item in feed.collect(calm(quiet=DIGEST_QUIET_SECONDS))] == ["While you were busy, Report has finished."]


def test_an_old_pause_item_becomes_a_digest_and_a_very_old_digest_is_dropped():
    clock = Clock()
    feed = SupervisionFeed(clock)
    feed.submit(event("a", text="A.", at=clock()))
    feed.submit(event("b", urgency="digest", at=clock()))
    clock.now += STALE_NEXT_PAUSE_SECONDS + 1
    feed.collect(calm(quiet=0.0, engaged=True))
    assert {item.task_id: item.urgency for item in feed.pending} == {"a": "digest", "b": "digest"}
    clock.now += STALE_DIGEST_SECONDS
    feed.collect(calm(quiet=0.0, engaged=True))
    assert feed.pending == []


def test_forgetting_a_task_drops_its_events_and_can_target_one_kind():
    feed = SupervisionFeed(Clock())
    feed.submit(event("a", kind="needs_input", urgency="now", text="x"))
    feed.submit(event("a", text="y"))
    feed.forget_task("a", "needs_input")
    assert [item.kind for item in feed.pending] == ["completed"]
    feed.forget_task("a")
    assert feed.pending == []


def test_an_empty_feed_delivers_nothing():
    assert SupervisionFeed(Clock()).collect(calm()) == []
