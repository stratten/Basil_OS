"""The AppleScript dictionary loader turns an application's own scripting dictionary into the name lists the read-only classifier uses."""

import pytest

from api.services.agent_processing.tools.safety import applescript_dictionary as dictionary
from api.services.agent_processing.tools.safety.applescript_dictionary import AppVocabulary, load_vocabulary, parse_sdef

SDEF = """<?xml version="1.0" encoding="UTF-8"?>
<dictionary xmlns:xi="http://www.w3.org/2003/XInclude">
  <xi:include href="file:///System/Library/ScriptingDefinitions/CocoaStandard.sdef" xpointer="element(/1/1)"/>
  <suite name="Sample Suite" code="Smpl">
    <command name="reload calendars" code="Smpl1111"><synonym name="refresh calendars"/></command>
    <event name="geturl" code="GURLGURL"/>
    <class name="calendar" plural="calendars" code="Calr">
      <synonym name="schedule" plural="schedules"/>
      <property name="display name" code="pnam"/>
      <element type="event"/>
    </class>
    <class name="event" plural="events" code="Evnt"><property name="summary" code="summ"/></class>
    <enumeration name="view kind" code="vwkd"><enumerator name="day view" code="dayv"/></enumeration>
  </suite>
</dictionary>
"""

STANDARD_SUITE = """<dictionary><suite name="Standard Suite"><command name="make" code="corecrel"/><command name="delete" code="coredelo"/><class name="window" plural="windows" code="cwin"/></suite></dictionary>"""


def _included(href: str):
    return STANDARD_SUITE if href.endswith("CocoaStandard.sdef") else None


def test_commands_and_terms_are_collected_in_lower_case():
    vocabulary = parse_sdef("sample", SDEF, _included)

    assert {"reload calendars", "refresh calendars", "geturl"} <= vocabulary.commands
    assert {"calendar", "calendars", "schedule", "schedules", "display name", "event", "events", "summary", "day view"} <= vocabulary.terms


def test_the_shared_standard_suite_is_read_through_its_include():
    vocabulary = parse_sdef("sample", SDEF, _included)

    assert {"make", "delete"} <= vocabulary.commands
    assert "windows" in vocabulary.terms


def test_an_include_that_cannot_be_read_is_skipped_and_the_rest_still_loads():
    vocabulary = parse_sdef("sample", SDEF, lambda href: None)

    assert "reload calendars" in vocabulary.commands
    assert "make" not in vocabulary.commands


def test_a_name_that_is_both_a_command_and_a_term_counts_as_a_command():
    xml_text = '<dictionary><suite name="s"><command name="close" code="x"/><class name="close" code="y"/></suite></dictionary>'

    vocabulary = parse_sdef("sample", xml_text, lambda href: None)

    assert "close" in vocabulary.commands
    assert "close" not in vocabulary.terms


def test_names_property_returns_commands_and_terms_together():
    vocabulary = AppVocabulary("sample", frozenset({"make"}), frozenset({"event"}))

    assert vocabulary.names == frozenset({"make", "event"})


@pytest.mark.parametrize("xml_text", ["", "not xml", "<dictionary><suite name='empty'/></dictionary>"])
def test_text_that_is_not_a_usable_dictionary_gives_none(xml_text):
    assert parse_sdef("sample", xml_text, lambda href: None) is None


def test_an_include_outside_the_system_scripting_definitions_folder_is_never_read():
    assert dictionary._read_included("file:///etc/passwd") is None
    assert dictionary._read_included("file:///System/Library/ScriptingDefinitions/../../../etc/hosts") is None
    assert dictionary._read_included("https://example.com/x.sdef") is None
    assert dictionary._read_included("") is None


@pytest.mark.parametrize("name", ["", "../etc", "mail/../../x", "Mail;rm", "a" * 80, "-leading"])
def test_an_application_name_that_is_not_a_plain_name_is_refused_without_any_lookup(monkeypatch, name):
    def explode(*args, **kwargs):
        raise AssertionError("must not look for a bundle")

    monkeypatch.setattr(dictionary, "_find_bundle", explode)

    assert load_vocabulary(name) is None


@pytest.fixture
def clean_cache():
    dictionary.clear_vocabulary_cache()
    yield
    dictionary.clear_vocabulary_cache()


def test_a_loaded_dictionary_is_cached_for_the_life_of_the_process(monkeypatch, clean_cache):
    reads = []
    monkeypatch.setattr(dictionary, "_find_bundle", lambda name: "bundle")
    monkeypatch.setattr(dictionary, "_read_sdef", lambda bundle: reads.append(bundle) or SDEF)
    monkeypatch.setattr(dictionary, "_read_included", _included)

    first = load_vocabulary("Sample")
    second = load_vocabulary("sample")

    assert first is second
    assert first is not None
    assert len(reads) == 1


def test_a_failed_load_is_not_retried_straight_away_but_is_after_the_retry_window(monkeypatch, clean_cache):
    attempts = []
    monkeypatch.setattr(dictionary, "_find_bundle", lambda name: attempts.append(name) or None)
    clock = {"now": 1000.0}
    monkeypatch.setattr(dictionary.time, "monotonic", lambda: clock["now"])

    assert load_vocabulary("missing") is None
    assert load_vocabulary("missing") is None
    assert len(attempts) == 1

    clock["now"] += dictionary.FAILURE_RETRY_SECONDS + 1
    assert load_vocabulary("missing") is None
    assert len(attempts) == 2


def test_clearing_the_cache_for_named_applications_forgets_only_those(monkeypatch, clean_cache):
    monkeypatch.setattr(dictionary, "_find_bundle", lambda name: "bundle")
    monkeypatch.setattr(dictionary, "_read_sdef", lambda bundle: SDEF)
    monkeypatch.setattr(dictionary, "_read_included", _included)
    first_one, first_two = load_vocabulary("one"), load_vocabulary("two")

    dictionary.clear_vocabulary_cache(["one"])

    assert load_vocabulary("two") is first_two
    assert load_vocabulary("one") is not first_one


def test_a_failing_sdef_gives_none(monkeypatch, clean_cache):
    monkeypatch.setattr(dictionary, "_find_bundle", lambda name: "bundle")
    monkeypatch.setattr(dictionary, "_read_sdef", lambda bundle: None)

    assert load_vocabulary("broken") is None
