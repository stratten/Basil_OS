"""The AppleScript read-only classifier with application dictionaries and the JavaScript check, using sanitized scripts shaped like the ones the agent really writes.

The dictionaries here are small stand-ins so the tests run anywhere. The final tests read the real dictionaries and are skipped when macOS or the application is missing.
"""

from pathlib import Path

import pytest

from api.services.agent_processing.tools.safety.applescript_dictionary import AppVocabulary, load_vocabulary
from api.services.agent_processing.tools.safety.applescript_read_only_classifier import classify_applescript_read_only
from api.services.agent_processing.tools.safety.javascript_read_only_classifier import classify_javascript_read_only
from api.services.agent_processing.tools.safety.risk_assessment import RiskAssessor

_ASSESSOR = RiskAssessor()

_STANDARD_COMMANDS = {"close", "count", "delete", "duplicate", "exists", "make", "move", "open", "print", "quit", "save"}

VOCABULARIES = {
    "calendar": AppVocabulary(
        "calendar",
        frozenset(_STANDARD_COMMANDS | {"show", "reload calendars", "switch view"}),
        frozenset({"calendar", "calendars", "event", "events", "summary", "description", "start date", "end date", "display name", "attendee", "attendees", "email", "uid", "location", "writable"}),
    ),
    "google chrome": AppVocabulary(
        "google chrome",
        frozenset(_STANDARD_COMMANDS | {"execute", "reload", "go back", "go forward", "select all", "view source", "undo", "redo", "stop"}),
        frozenset({"window", "windows", "tab", "tabs", "active tab", "url", "title", "loading", "mode"}),
    ),
    "safari": AppVocabulary(
        "safari",
        frozenset(_STANDARD_COMMANDS | {"do javascript", "search the web", "show bookmarks"}),
        frozenset({"window", "windows", "tab", "tabs", "current tab", "document", "documents", "url", "name", "source", "text"}),
    ),
    "system events": AppVocabulary(
        "system events",
        frozenset(_STANDARD_COMMANDS | {"click", "keystroke", "key code", "key down", "key up", "perform", "log out", "restart", "shut down", "sleep"}),
        frozenset({"process", "processes", "application process", "window", "windows", "frontmost", "name", "button", "menu item", "file", "value"}),
    ),
    "messages": AppVocabulary(
        "messages",
        frozenset(_STANDARD_COMMANDS | {"send", "login", "logout"}),
        frozenset({"participant", "participants", "full name", "handle", "service", "services", "account", "accounts", "buddy", "buddies", "chat", "chats"}),
    ),
}


def _lookup(name: str):
    return VOCABULARIES.get(name)


def _classify(script: str, vocabulary_for=_lookup, javascript=classify_javascript_read_only):
    return classify_applescript_read_only(script, _ASSESSOR.is_read_only_command, vocabulary_for, javascript)


ALLOWED = {
    "calendar loop with plain variables inside the tell": (
        'set outText to ""\n'
        'tell application "Calendar"\n'
        '\tset d1 to date "Monday, January 5, 2026 12:00:00 PM"\n'
        '\tset d2 to date "Monday, January 5, 2026 3:00:00 PM"\n'
        "\trepeat with c in calendars\n"
        "\t\ttry\n"
        "\t\t\tset evs to (every event of c whose start date ≥ d1 and start date ≤ d2)\n"
        "\t\t\trepeat with e in evs\n"
        '\t\t\t\tset outText to outText & (name of c) & " | " & (summary of e) & " | " & (start date of e as string) & linefeed\n'
        "\t\t\tend repeat\n"
        "\t\tend try\n"
        "\tend repeat\n"
        "end tell\n"
        "return outText"
    ),
    "a property whose name contains a mutating word": (
        'tell application "Calendar"\n'
        "\trepeat with c in calendars\n"
        "\t\ttry\n"
        "\t\t\trepeat with a in attendees of (first event of c)\n"
        '\t\t\t\tlog (display name of a) & " <" & (email of a) & ">"\n'
        "\t\t\tend repeat\n"
        "\t\tend try\n"
        "\tend repeat\n"
        "end tell"
    ),
    "short variable names that are not dictionary terms": (
        'tell application "Messages"\n'
        '\tset matches to (every participant whose full name contains "Smith" or handle contains "smith")\n'
        "\trepeat with p in matches\n"
        "\t\tlog (full name of p) & (handle of p)\n"
        "\tend repeat\n"
        "end tell"
    ),
    "on run wrapper": 'on run\n\tset total to 3\n\ttell application "Calendar" to get summary of first event of calendar 1\nend run',
    "text item delimiters": 'set AppleScript\'s text item delimiters to "/"\nreturn text items of "a/b"',
    "system events frontmost process": 'tell application "System Events" to get name of first application process whose frontmost is true',
    "system events windows through a nested tell": (
        'set outText to ""\n'
        'tell application "System Events"\n'
        '\tif exists process "Editor" then\n'
        '\t\ttell process "Editor"\n'
        "\t\t\trepeat with w in windows\n"
        "\t\t\t\tset outText to outText & (name of w) & linefeed\n"
        "\t\t\tend repeat\n"
        "\t\tend tell\n"
        "\tend if\n"
        "end tell\n"
        "return outText"
    ),
    "chrome javascript literal": (
        'tell application "Google Chrome"\n'
        "set r to execute (active tab of window 1) javascript \"(function(){var w=document.querySelector('#a'); return w? w.outerHTML.substring(0,200):'none';})()\"\n"
        "return r\n"
        "end tell"
    ),
    "chrome javascript held in a variable set once": (
        'tell application "Google Chrome"\n'
        "set js to \"Array.from(document.querySelectorAll('[data-id]')).map(e=>e.dataset.id).join(',')\"\n"
        "return execute active tab of window id 5 javascript js\n"
        "end tell"
    ),
    "chrome javascript inside a repeat after navigating to a literal link": (
        'tell application "Google Chrome"\n'
        "set t to active tab of window 1\n"
        'set URL of t to "https://example.com/page?a=1&b=2"\n'
        "delay 2\n"
        "return execute t javascript \"document.title\"\n"
        "end tell"
    ),
    "safari javascript": 'tell application "Safari" to do JavaScript "document.title" in current tab of window 1',
    "chrome navigation inline": 'tell application "Google Chrome" to set URL of active tab of window 1 to "http://example.com/"',
}

DENIED = {
    "set a dictionary term inside the tell": ('tell application "Calendar"\n\tset summary to "x"\nend tell', "term of the application"),
    "set a language term inside the tell": ('tell application "Calendar"\n\tset text to "x"\nend tell', "term of the application"),
    "make": ('tell application "Calendar"\n\tset ev to make new event\nend tell', "make"),
    "a dictionary command that is not a mutating word": ('tell application "Calendar" to reload calendars', "reload calendars"),
    "show": ('tell application "Calendar"\n\tshow first event\nend tell', "show"),
    "activate": ('tell application "Calendar"\n\tactivate\nend tell', "activate"),
    "system events key press": ('tell application "System Events" to keystroke "v" using command down', "keystroke"),
    "system events click": ('tell application "System Events" to click button 1 of window 1 of process "Editor"', "click"),
    "system events set a property": ('tell application "System Events"\n\tset frontmost of process "Editor" to true\nend tell', "plain variable"),
    "messages send": ('tell application "Messages" to send "hi" to buddy "x"', "send"),
    "chrome javascript that clicks": (
        'tell application "Google Chrome"\nset r to execute active tab of window 1 javascript "document.querySelector(\'button\').click()"\nend tell',
        "click",
    ),
    "chrome javascript that navigates": (
        'tell application "Google Chrome"\nset r to execute active tab of window 1 javascript "location.href = \'http://example.com\'"\nend tell',
        "assigns",
    ),
    "chrome javascript built from pieces": (
        'tell application "Google Chrome"\nset part to "document"\nreturn execute active tab of window 1 javascript part & ".title"\nend tell',
        "single literal",
    ),
    "chrome javascript variable bound twice": (
        'tell application "Google Chrome"\nset js to "document.title"\nset js to js & "; location.reload()"\nreturn execute active tab of window 1 javascript js\nend tell',
        "single literal",
    ),
    "chrome javascript variable bound by a loop": (
        'tell application "Google Chrome"\nset js to "document.title"\nrepeat with js in {"x"}\nend repeat\nreturn execute active tab of window 1 javascript js\nend tell',
        "single literal",
    ),
    "chrome javascript variable never set": (
        'tell application "Google Chrome"\nreturn execute active tab of window 1 javascript js\nend tell',
        "single literal",
    ),
    "execute inside another application": ('tell application "Calendar"\nreturn execute first event javascript "document.title"\nend tell', "execute"),
    "navigation to a variable": ('tell application "Google Chrome"\nset u to "http://example.com"\nset URL of active tab of window 1 to u\nend tell', "plain http"),
    "navigation to joined text": ('tell application "Google Chrome"\nset URL of active tab of window 1 to "http://example.com/" & "x"\nend tell', "plain http"),
    "navigation to a javascript link": ('tell application "Google Chrome"\nset URL of active tab of window 1 to "javascript:alert(1)"\nend tell', "plain http"),
    "navigation to a file link": ('tell application "Google Chrome"\nset URL of active tab of window 1 to "file:///etc/hosts"\nend tell', "plain http"),
    "navigation in a non-browser": ('tell application "Calendar"\nset URL of first event to "http://example.com"\nend tell', "something other than a browser tab"),
    "navigation outside any tell": ('set URL of x to "http://example.com"', "something other than a browser tab"),
    "nested tell of another application": ('tell application "Calendar"\n\ttell application "Terminal"\n\t\tget name\n\tend tell\nend tell', "not on the read-oriented"),
    "nested tell that names an app by its short word": ('tell application "System Events"\n\ttell app "Terminal"\n\t\tget name\n\tend tell\nend tell', "plain part"),
    "nested tell of a variable": (
        'tell application "System Events"\n\tset target to first process\n\ttell target\n\t\tget name\n\tend tell\nend tell',
        "plain part",
    ),
    "nested tell with a variable inside the target": (
        'set owner to 1\ntell application "System Events"\n\ttell process owner\n\t\tget name\n\tend tell\nend tell',
        "plain part",
    ),
    "an application stored in a variable": (
        'tell application "System Events"\n\tset other to application "Terminal"\nend tell',
        "application",
    ),
    "a handler definition": ("on doThing()\nreturn 1\nend doThing", "not recognized"),
    "on run inside a block": ('tell application "Calendar"\non run\nend run\nend tell', "on run"),
    "shell command with a variable": ('set d to "x"\ndo shell script "ls " & d', "single literal"),
    "set the clipboard": ('set the clipboard to "x"', "plain variable"),
}


@pytest.mark.parametrize("script", ALLOWED.values(), ids=ALLOWED.keys())
def test_a_read_only_script_is_allowed_with_dictionaries_and_the_javascript_check(script):
    verdict = _classify(script)

    assert verdict.is_read_only, verdict.reason


@pytest.mark.parametrize(("script", "reason_fragment"), DENIED.values(), ids=DENIED.keys())
def test_a_script_that_could_change_something_still_asks_with_a_reason(script, reason_fragment):
    verdict = _classify(script)

    assert not verdict.is_read_only
    assert reason_fragment in verdict.reason, verdict.reason


def test_system_events_asks_when_its_dictionary_is_not_available():
    script = 'tell application "System Events" to get name of first application process whose frontmost is true'

    assert _classify(script).is_read_only
    verdict = _classify(script, vocabulary_for=lambda name: None)
    assert not verdict.is_read_only
    assert "dictionary could not be read" in verdict.reason
    assert not classify_applescript_read_only(script, _ASSESSOR.is_read_only_command).is_read_only


def test_a_failing_dictionary_lookup_falls_back_to_the_strict_rules():
    def broken(name):
        raise RuntimeError("sdef failed")

    script = 'tell application "Calendar"\n\tset evs to every event\nend tell'

    verdict = _classify(script, vocabulary_for=broken)

    assert not verdict.is_read_only
    assert "could be an application property" in verdict.reason


def test_without_the_dictionary_the_strict_variable_rule_still_applies():
    script = 'tell application "Calendar"\n\tset evs to every event\nend tell'

    assert _classify(script).is_read_only
    assert not _classify(script, vocabulary_for=None).is_read_only


def test_browser_javascript_asks_when_no_javascript_check_is_given():
    script = 'tell application "Google Chrome" to return execute active tab of window 1 javascript "document.title"'

    assert _classify(script).is_read_only
    verdict = _classify(script, javascript=None)
    assert not verdict.is_read_only
    assert "cannot be checked" in verdict.reason


def test_the_refusal_reason_names_the_javascript_problem():
    script = 'tell application "Google Chrome" to return execute active tab of window 1 javascript "fetch(\'http://example.com\')"'

    verdict = _classify(script)

    assert not verdict.is_read_only
    assert "JavaScript that is not provably read-only" in verdict.reason
    assert "fetch" in verdict.reason


def test_a_script_that_mixes_a_read_and_one_mutation_asks():
    script = (
        'tell application "Google Chrome"\n'
        'set t to active tab of window 1\n'
        'set a to execute t javascript "document.title"\n'
        'set b to execute t javascript "document.querySelector(\'a\').click()"\n'
        "end tell"
    )

    assert not _classify(script).is_read_only


# The tests below read the real dictionaries and run only on a Mac that has the applications.


def _real(name: str):
    if not Path("/usr/bin/sdef").exists():
        pytest.skip("sdef is only available on macOS")
    vocabulary = load_vocabulary(name)
    if vocabulary is None:
        pytest.skip(f"{name} is not installed")
    return vocabulary


def test_the_real_calendar_dictionary_names_its_commands_and_properties():
    vocabulary = _real("calendar")

    assert {"make", "delete"} <= vocabulary.commands
    assert {"summary", "start date", "display name"} <= vocabulary.terms


def test_a_calendar_read_is_allowed_and_a_calendar_change_asks_with_the_real_dictionary():
    _real("calendar")
    read = 'tell application "Calendar"\n\tset evs to (every event of calendar 1 whose start date > (current date))\n\treturn summary of first item of evs\nend tell'
    change = 'tell application "Calendar"\n\tset ev to make new event at end of events of calendar 1\nend tell'

    assert _classify(read, vocabulary_for=load_vocabulary).is_read_only
    assert not _classify(change, vocabulary_for=load_vocabulary).is_read_only


def test_a_chrome_page_query_is_allowed_and_a_click_asks_with_the_real_dictionary():
    _real("google chrome")
    query = 'tell application "Google Chrome" to return execute active tab of window 1 javascript "document.title"'
    click = 'tell application "Google Chrome" to return execute active tab of window 1 javascript "document.body.click()"'

    assert _classify(query, vocabulary_for=load_vocabulary).is_read_only
    assert not _classify(click, vocabulary_for=load_vocabulary).is_read_only


def test_system_events_input_commands_ask_with_the_real_dictionary():
    _real("system events")

    assert not _classify('tell application "System Events" to keystroke "a"', vocabulary_for=load_vocabulary).is_read_only
    assert not _classify('tell application "System Events" to key code 36', vocabulary_for=load_vocabulary).is_read_only
    assert _classify(
        'tell application "System Events" to get name of first application process whose frontmost is true', vocabulary_for=load_vocabulary
    ).is_read_only
