"""The scripting vocabulary of a macOS application, read from the application's own scripting dictionary.

Every scriptable application publishes the exact list of commands, classes, properties, and elements it understands, and `/usr/bin/sdef` prints it as XML. The AppleScript read-only classifier uses that list instead of guessing: a name that is in the dictionary is an application term (a property to read, or a command that might change something), and a name that is not in it is a variable the script made up. The dictionary is the authority for the application, so the classifier does not need a hand-kept list of verbs and property names per application.

Nothing here is trusted to decide that a script is safe. A missing application, a failing `sdef`, or an unreadable dictionary gives None, and the classifier then falls back to its strict rules without a dictionary.
"""

from __future__ import annotations

import logging
import re
import subprocess
import threading
import time
import xml.etree.ElementTree as ElementTree
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Dict, FrozenSet, Iterable, List, Optional, Set, Tuple
from urllib.parse import unquote

logger = logging.getLogger(__name__)

SDEF_EXECUTABLE = "/usr/bin/sdef"
SDEF_TIMEOUT_SECONDS = 20
FAILURE_RETRY_SECONDS = 300

_APPLICATION_NAME = re.compile(r"^[a-z0-9][a-z0-9 ._-]{0,60}$")

_APPLICATION_DIRECTORIES: Tuple[Path, ...] = (
    Path("/Applications"),
    Path("/Applications/Utilities"),
    Path("/System/Applications"),
    Path("/System/Applications/Utilities"),
    Path("/System/Library/CoreServices"),
    Path("/System/Library/CoreServices/Applications"),
    Path.home() / "Applications",
)

_SYSTEM_DEFINITIONS_DIRECTORY = Path("/System/Library/ScriptingDefinitions")
_MAX_INCLUDED_FILES = 20

_COMMAND_TAGS = frozenset({"command", "event"})
_TERM_TAGS = frozenset({"class", "class-extension", "property", "enumerator", "value-type", "record-type"})

# Words of the AppleScript language itself, which are not in any application's dictionary but are not free variable names either.
LANGUAGE_TERMS: FrozenSet[str] = frozenset(
    {
        "it", "its", "me", "my", "result", "text", "date", "time", "day", "month", "year", "weekday", "minutes", "hours", "seconds", "days", "weeks", "pi", "tab", "return",
        "space", "quote", "linefeed", "true", "false", "missing", "value", "item", "items", "list", "record", "string", "number", "integer", "real", "boolean", "class",
        "contents", "every", "some", "first", "last", "middle", "front", "back", "beginning", "end", "rest", "reverse", "id", "name", "version", "folder", "file",
        "alias", "application", "script", "window", "document", "properties", "length", "words", "characters", "paragraphs", "ask", "yes", "no", "case", "ignoring", "considering",
    }
)


@dataclass(frozen=True)
class AppVocabulary:
    """Lower-case names from one application's scripting dictionary."""

    application: str
    commands: FrozenSet[str]
    terms: FrozenSet[str]

    @property
    def names(self) -> FrozenSet[str]:
        """Every name the dictionary defines, commands included."""
        return self.commands | self.terms


def _read_included(href: str) -> Optional[str]:
    """Text of an `xi:include` target. `sdef` leaves the shared Standard Suite (make, delete, close, count, and so on) as an include, so it has to be read here. Only files inside the system scripting-definitions folder are read."""
    if not href.startswith("file://"):
        return None
    try:
        path = Path(unquote(href[len("file://"):])).resolve()
        if not path.is_relative_to(_SYSTEM_DEFINITIONS_DIRECTORY) or path.suffix != ".sdef":
            return None
        return path.read_text(encoding="utf-8", errors="replace")
    except (OSError, ValueError):
        return None


def _dictionary_roots(root: ElementTree.Element, read_included: Callable[[str], Optional[str]]) -> List[ElementTree.Element]:
    """The dictionary root plus every dictionary it includes, each file read once and at most `_MAX_INCLUDED_FILES` in total."""
    roots = [root]
    seen: Set[str] = set()
    index = 0
    while index < len(roots) and len(seen) < _MAX_INCLUDED_FILES:
        for element in roots[index].iter():
            tag = element.tag.rsplit("}", 1)[-1] if isinstance(element.tag, str) else ""
            href = element.get("href") if tag == "include" else None
            if not href or href in seen or len(seen) >= _MAX_INCLUDED_FILES:
                continue
            seen.add(href)
            included_text = read_included(href)
            if not included_text:
                continue
            try:
                roots.append(ElementTree.fromstring(included_text))
            except ElementTree.ParseError:
                continue
        index += 1
    return roots


def parse_sdef(application: str, xml_text: str, read_included: Callable[[str], Optional[str]] = _read_included) -> Optional[AppVocabulary]:
    """Build the vocabulary from sdef XML; None when the text is not a usable dictionary."""
    try:
        root = ElementTree.fromstring(xml_text)
    except ElementTree.ParseError:
        return None
    commands: Set[str] = set()
    terms: Set[str] = set()

    def add(target: Set[str], value: Optional[str]) -> None:
        if value and value.strip():
            target.add(value.strip().lower())

    elements = (element for dictionary in _dictionary_roots(root, read_included) for element in dictionary.iter())
    for element in elements:
        tag = element.tag.rsplit("}", 1)[-1] if isinstance(element.tag, str) else ""
        if tag in _COMMAND_TAGS:
            add(commands, element.get("name"))
            for synonym in element.findall("synonym"):
                add(commands, synonym.get("name"))
        elif tag in _TERM_TAGS:
            add(terms, element.get("name"))
            add(terms, element.get("plural"))
            for synonym in element.findall("synonym"):
                add(terms, synonym.get("name"))
                add(terms, synonym.get("plural"))
        elif tag == "element":
            add(terms, element.get("type"))
    if not commands and not terms:
        return None
    # A name that is both a command and a term is treated as a command, which is the cautious reading.
    return AppVocabulary(application=application, commands=frozenset(commands), terms=frozenset(terms - commands))


def _find_bundle(application: str) -> Optional[Path]:
    wanted = f"{application}.app"
    for directory in _APPLICATION_DIRECTORIES:
        try:
            for entry in directory.iterdir():
                if entry.name.lower() == wanted:
                    return entry
        except OSError:
            continue
    return None


def _read_sdef(bundle: Path) -> Optional[str]:
    try:
        completed = subprocess.run([SDEF_EXECUTABLE, str(bundle)], capture_output=True, text=True, timeout=SDEF_TIMEOUT_SECONDS, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    return completed.stdout if completed.returncode == 0 and completed.stdout.strip() else None


_lock = threading.Lock()
_loaded: Dict[str, AppVocabulary] = {}
_failed_at: Dict[str, float] = {}


def load_vocabulary(application: str) -> Optional[AppVocabulary]:
    """The scripting vocabulary of the named application, cached for the life of the process; None when it cannot be read. Failures are retried after a few minutes."""
    name = (application or "").strip().lower()
    if not _APPLICATION_NAME.match(name):
        return None
    with _lock:
        if name in _loaded:
            return _loaded[name]
        failed = _failed_at.get(name)
        if failed is not None and time.monotonic() - failed < FAILURE_RETRY_SECONDS:
            return None
    vocabulary: Optional[AppVocabulary] = None
    bundle = _find_bundle(name)
    if bundle is not None:
        xml_text = _read_sdef(bundle)
        vocabulary = parse_sdef(name, xml_text) if xml_text else None
    with _lock:
        if vocabulary is None:
            _failed_at[name] = time.monotonic()
            logger.info("No scripting dictionary available for '%s'; AppleScript read-only checks use the strict rules without it", name)
        else:
            _loaded[name] = vocabulary
            _failed_at.pop(name, None)
    return vocabulary


def clear_vocabulary_cache(applications: Optional[Iterable[str]] = None) -> None:
    """Forget cached dictionaries, all of them or only the named ones. Used by tests."""
    with _lock:
        if applications is None:
            _loaded.clear()
            _failed_at.clear()
            return
        for application in applications:
            _loaded.pop(application.lower(), None)
            _failed_at.pop(application.lower(), None)


__all__ = ["AppVocabulary", "LANGUAGE_TERMS", "clear_vocabulary_cache", "load_vocabulary", "parse_sdef"]
