"""Conservative proof that an AppleScript only reads data and changes nothing.

A script is read-only only when every statement is one this module recognizes and positively understands. Anything it cannot parse, any application
outside a short list of read-oriented applications, any mutating verb, and any shell command that the shell classifier does not call read-only makes
the whole script "not read-only", which keeps the normal approval prompt. A false "not read-only" costs one approval click; a false "read-only" would
let a change run unasked, so every ambiguity resolves toward the prompt.

"Read-only" means no side effects: it cannot change files, settings, mail, calendar, or system state and cannot send anything. It does not mean
"harmless to read": macOS still asks the user for permission before an application shares private data.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Callable, Dict, List, Optional, Set, Tuple

from .applescript_dictionary import LANGUAGE_TERMS, AppVocabulary

READ_ORIENTED_APPLICATIONS: frozenset[str] = frozenset(
    {
        "system events",
        "mail",
        "microsoft outlook",
        "calendar",
        "reminders",
        "notes",
        "contacts",
        "finder",
        "safari",
        "google chrome",
        "music",
        "messages",
    }
)

MUTATING_WORDS: frozenset[str] = frozenset(
    {
        "make", "new", "delete", "remove", "move", "duplicate", "copy", "send", "open", "activate", "launch", "quit", "close", "save", "print",
        "keystroke", "key", "click", "press", "perform", "select", "choose", "display", "say", "beep", "run", "load", "store", "write",
        "append", "import", "export", "reveal", "eject", "mount", "unmount", "empty", "restart", "shut", "sleep", "reply", "forward",
        "redirect", "compose", "add", "insert", "paste", "set", "do", "execute", "administrator", "privileges", "trash", "rename", "tag",
        "mark", "flag", "unflag", "archive", "dismiss", "snooze", "stop", "play", "pause", "login", "logout", "log_out", "post",
        "upload", "download", "install", "uninstall", "kill", "terminate", "clear", "reset", "update", "modify", "change", "edit", "create",
        "check", "get_url", "connect", "disconnect", "enable", "disable", "toggle", "apply",
    }
)

# System Events can press keys and click, so it is trusted only when its own dictionary is available to name every one of its commands.
VOCABULARY_REQUIRED_APPLICATIONS: frozenset[str] = frozenset({"system events"})

# Browsers whose tabs may be pointed at a plain web link, and the scripting phrase each uses to run JavaScript.
NAVIGATION_APPLICATIONS: frozenset[str] = frozenset({"safari", "google chrome"})

# Commands that only read, so they stay allowed even though the application's dictionary lists them as commands.
READ_COMMANDS: frozenset[str] = frozenset({"get", "count", "exists"})

# Receives the name of an application (lower case) and returns its dictionary, or None when that cannot be read.
VocabularyLookup = Callable[[str], Optional[AppVocabulary]]
# Judges a JavaScript snippet that the script would run in a browser tab.
JavaScriptCheck = Callable[[str], "ReadOnlyVerdict"]

_STATEMENT_ENDERS = {"tell", "repeat", "if", "try", "timeout", "run"}
# `application` or `app` in an expression names an application, except in the System Events term `application process`.
_APPLICATION_REFERENCE = re.compile(r"\bapp(?:lication)?\b(?!\s+process)", re.IGNORECASE)
_LEADING_WORDS = frozenset({"the", "first", "last", "front", "back", "middle", "every", "some", "a", "an"})
_CHROME_EXECUTE = re.compile(r'\bexecute\s+(?P<tab>.+?)\s+javascript\s+(?P<code>"__STR\d+__"|[A-Za-z_][A-Za-z0-9_]*)(?!\s*[&\w"])', re.IGNORECASE)
_SAFARI_DO_JAVASCRIPT = re.compile(r'\bdo\s+javascript\s+(?P<code>"__STR\d+__"|[A-Za-z_][A-Za-z0-9_]*)\s+in\s+(?P<tab>.+)$', re.IGNORECASE)
_CHROME_EXECUTE_ANY = re.compile(r"\bexecute\b.+\bjavascript\b", re.IGNORECASE)
_SAFARI_DO_JAVASCRIPT_ANY = re.compile(r"\bdo\s+javascript\b", re.IGNORECASE)
_SET_URL = re.compile(r"^set\s+url\s+of\s+(?P<tab>.+?)\s+to\s+(?P<value>.+)$", re.IGNORECASE)
_SET_TEXT_DELIMITERS = re.compile(r"^set\s+applescript's\s+text\s+item\s+delimiters\s+to\s+(?P<value>.+)$", re.IGNORECASE)
_WEB_LINK = re.compile(r"^https?://[^\s\"'<>\\]+$", re.IGNORECASE)
_BINDING = re.compile(r"\b(?:set\s+([A-Za-z_][A-Za-z0-9_]*)\s+to|repeat\s+with\s+([A-Za-z_][A-Za-z0-9_]*)|on\s+error\s+([A-Za-z_][A-Za-z0-9_]*))", re.IGNORECASE)
_SIMPLE_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_WORD = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_STRING_TOKEN = re.compile(r'"__STR(\d+)__"')
# A date held in a local variable is a value the script owns, so changing one of its parts (`set time of d0 to 0` for midnight) changes nothing outside the script. That holds only for a variable this script assigned from `current date` or a date literal, and only for these parts.
_SET_DATE_PART = re.compile(r"^set\s+(time|hours|minutes|seconds|day|month|year)\s+of\s+([A-Za-z_][A-Za-z0-9_]*)\s+to\s+(.+)$", re.IGNORECASE)
_DATE_SOURCE = re.compile(r'^\(?\s*(current\s+date|date\s+"__STR\d+__")\s*\)?$', re.IGNORECASE)
_SHELL_CALL = re.compile(r'do\s+shell\s+script\s+("__STR\d+__")(?!\s*[&\w])', re.IGNORECASE)


@dataclass(frozen=True)
class ReadOnlyVerdict:
    """The classifier's answer and, when it is False, the first reason, for logs and tests."""

    is_read_only: bool
    reason: str


def _no(reason: str) -> ReadOnlyVerdict:
    return ReadOnlyVerdict(False, reason)


def _mask_strings_and_comments(script: str) -> Optional[Tuple[List[str], List[str]]]:
    """Logical lines with every string literal replaced by a placeholder and comments removed; None when the text cannot be read reliably."""
    pieces: List[str] = []
    literals: List[str] = []
    index, length = 0, len(script)
    while index < length:
        char = script[index]
        if char == '"':
            cursor, buffer = index + 1, []
            while cursor < length:
                if script[cursor] == "\\" and cursor + 1 < length:
                    buffer.append(script[cursor:cursor + 2])
                    cursor += 2
                    continue
                if script[cursor] == '"':
                    break
                buffer.append(script[cursor])
                cursor += 1
            else:
                return None
            literals.append("".join(buffer))
            pieces.append(f'"__STR{len(literals) - 1}__"')
            index = cursor + 1
        elif script.startswith("(*", index):
            depth, cursor = 1, index + 2
            while cursor < length and depth:
                if script.startswith("(*", cursor):
                    depth, cursor = depth + 1, cursor + 2
                elif script.startswith("*)", cursor):
                    depth, cursor = depth - 1, cursor + 2
                else:
                    cursor += 1
            if depth:
                return None
            pieces.append(" ")
            index = cursor
        elif script.startswith("--", index) or char == "#":
            while index < length and script[index] != "\n":
                index += 1
        else:
            pieces.append(char)
            index += 1
    text = re.sub(r"¬[ \t]*\n", " ", "".join(pieces))
    if "«" in text or "»" in text:
        return None
    lines = [line.strip() for line in text.split("\n")]
    return [line for line in lines if line], literals


def _unescape(literal: str) -> str:
    return re.sub(r"\\(.)", lambda match: {"n": "\n", "t": "\t", "r": "\r"}.get(match.group(1), match.group(1)), literal)


def _words(expression: str) -> Set[str]:
    return {word.lower() for word in _WORD.findall(_STRING_TOKEN.sub(" ", expression))}


def _expression_reason(expression: str) -> Optional[str]:
    """Why an expression is not read-only (a mutating verb appears in it), or None when it contains none."""
    offending = sorted(_words(expression) & MUTATING_WORDS)
    return f"uses the verb or word '{offending[0]}'" if offending else None


def _looks_like_private_variable(name: str) -> bool:
    """camelCase, underscored, or digit-bearing names are user variables; plain lowercase or ALLCAPS words are usually application properties."""
    if not _SIMPLE_NAME.match(name) or name.lower() in MUTATING_WORDS:
        return False
    has_inner_upper = any(char.isupper() for char in name[1:]) and any(char.islower() for char in name)
    return has_inner_upper or "_" in name or any(char.isdigit() for char in name)


class _Classifier:
    def __init__(
        self,
        literals: List[str],
        shell_is_read_only: Callable[[str], bool],
        vocabulary_for: Optional[VocabularyLookup] = None,
        javascript_is_read_only: Optional[JavaScriptCheck] = None,
        binding_counts: Optional[Dict[str, int]] = None,
    ) -> None:
        self.literals = literals
        self.shell_is_read_only = shell_is_read_only
        self.vocabulary_for = vocabulary_for
        self.javascript_is_read_only = javascript_is_read_only
        self.binding_counts = binding_counts or {}
        self.blocks: List[str] = []
        self.apps: List[str] = []
        self.known_locals: Set[str] = set()
        self.date_locals: Set[str] = set()
        self.js_literals: Dict[str, str] = {}
        self._vocabularies: Dict[str, Optional[AppVocabulary]] = {}
        self._term_patterns: Dict[int, Optional[re.Pattern[str]]] = {}
        self._command_patterns: Dict[int, Optional[re.Pattern[str]]] = {}

    def _tell_depth(self) -> int:
        return sum(1 for block in self.blocks if block == "tell")

    def _vocabulary(self, application: str) -> Optional[AppVocabulary]:
        """The application's scripting dictionary, or None when no lookup was given or the dictionary cannot be read."""
        if self.vocabulary_for is None:
            return None
        if application not in self._vocabularies:
            try:
                self._vocabularies[application] = self.vocabulary_for(application)
            except Exception:
                self._vocabularies[application] = None
        return self._vocabularies[application]

    def _current_vocabulary(self) -> Optional[AppVocabulary]:
        return self._vocabulary(self.apps[-1]) if self.apps else None

    def _open_tell(self, application: str) -> None:
        self.blocks.append("tell")
        self.apps.append(application)

    def _close_block(self) -> None:
        if self.blocks.pop() == "tell":
            self.apps.pop()

    def _term_pattern(self, vocabulary: AppVocabulary) -> Optional[re.Pattern[str]]:
        """Matches the application's property, class, and element names, so a name like 'display name' is not mistaken for the command 'display'. A single word that is also a mutating word stays suspect."""
        if id(vocabulary) not in self._term_patterns:
            phrases = sorted((term for term in vocabulary.terms if " " in term or term not in MUTATING_WORDS), key=len, reverse=True)
            self._term_patterns[id(vocabulary)] = re.compile(r"\b(?:" + "|".join(re.escape(phrase) for phrase in phrases) + r")\b") if phrases else None
        return self._term_patterns[id(vocabulary)]

    def _command_pattern(self, vocabulary: AppVocabulary) -> Optional[re.Pattern[str]]:
        if id(vocabulary) not in self._command_patterns:
            commands = sorted((command for command in vocabulary.commands if command not in READ_COMMANDS), key=len, reverse=True)
            self._command_patterns[id(vocabulary)] = re.compile(r"\b(?:" + "|".join(re.escape(command) for command in commands) + r")\b") if commands else None
        return self._command_patterns[id(vocabulary)]

    @staticmethod
    def _starts_with_term(target: str, vocabulary: AppVocabulary) -> bool:
        """True when the first words of a `tell` target (after any 'the', 'first', 'front', and similar) name a class, property, or element of the application."""
        words = _WORD.findall(_STRING_TOKEN.sub(" ", target).lower())
        while words and words[0] in _LEADING_WORDS:
            words = words[1:]
        return bool(words) and any(" ".join(words[:count]) in vocabulary.terms for count in range(min(len(words), 4), 0, -1))

    def _expression_reason(self, expression: str) -> Optional[str]:
        """Why an expression is not read-only. With the application's dictionary, a command the dictionary defines also counts, its property names no longer look like verbs, and naming another application is refused."""
        vocabulary = self._current_vocabulary()
        if vocabulary is None:
            return _expression_reason(expression)
        if _APPLICATION_REFERENCE.search(_STRING_TOKEN.sub(" ", expression)):
            return "names an application inside another application's block"
        text = _STRING_TOKEN.sub(" ", expression).lower()
        term_pattern = self._term_pattern(vocabulary)
        if term_pattern is not None:
            text = term_pattern.sub(" ", text)
        offending = sorted(set(_WORD.findall(text)) & MUTATING_WORDS)
        if offending:
            return f"uses the verb or word '{offending[0]}'"
        command_pattern = self._command_pattern(vocabulary)
        found = command_pattern.search(text) if command_pattern is not None else None
        return f"uses the command '{found.group(0)}', which can change {vocabulary.application.title()}" if found else None

    def _literal_for(self, token: str) -> Optional[str]:
        match = _STRING_TOKEN.fullmatch(token.strip())
        return _unescape(self.literals[int(match.group(1))]) if match else None

    def _shell_reason(self, statement: str) -> Tuple[str, Optional[str]]:
        """Replace an allowed ``do shell script "<literal>"`` with a neutral token, or report why it is not allowed."""
        if not re.search(r"\bdo\s+shell\s+script\b", statement, re.IGNORECASE):
            return statement, None
        match = _SHELL_CALL.search(statement)
        if not match or len(re.findall(r"\bdo\s+shell\s+script\b", statement, re.IGNORECASE)) != 1:
            return statement, "runs a shell command that is not a single literal string"
        command = self._literal_for(match.group(1))
        if not command or not self.shell_is_read_only(command):
            return statement, "runs a shell command that is not provably read-only"
        return statement[: match.start()] + "shellresult" + statement[match.end():], None

    def classify_line(self, line: str) -> Optional[str]:
        """None when the line is read-only; otherwise the reason it is not."""
        lowered = line.lower()
        tokens = lowered.split()
        head = tokens[0]

        if head == "end":
            expected = tokens[1] if len(tokens) > 1 else ""
            if expected not in _STATEMENT_ENDERS or not self.blocks or self.blocks[-1] != expected:
                return "has an unmatched or unknown 'end'"
            self._close_block()
            return None
        if lowered == "on run":
            if self.blocks:
                return "has 'on run' inside another block"
            self.blocks.append("run")
            return None
        if head == "try" and len(tokens) == 1:
            self.blocks.append("try")
            return None
        if lowered.startswith("on error"):
            if not self.blocks or self.blocks[-1] != "try":
                return "has 'on error' outside a try block"
            self.known_locals.update(word for word in _WORD.findall(line[len("on error"):]) if word.lower() not in {"number", "from", "to", "partial", "result"})
            return None
        if head == "else":
            if not self.blocks or self.blocks[-1] != "if":
                return "has 'else' outside an if block"
            rest = line[4:].strip()
            if rest.lower().startswith("if "):
                return self._condition_reason(rest[3:])
            return None if not rest else "has unexpected text after 'else'"
        if head == "if":
            return self._classify_if(line)
        if head == "repeat":
            return self._classify_repeat(line)
        if head == "tell":
            return self._classify_tell(line)
        if head == "with" and lowered.startswith("with timeout"):
            self.blocks.append("timeout")
            return self._expression_reason(line[len("with timeout"):])
        if head == "do" and lowered.startswith("do shell script"):
            return self._shell_check_and_scan(line)
        if (head == "do" and lowered.startswith("do javascript")) or head == "execute":
            # Allowed only when the browser JavaScript check accepts it; anywhere else `do` and `execute` are mutating words and the scan refuses them.
            return self._shell_check_and_scan(line)
        if head in {"get", "count", "exists", "return", "log", "delay"}:
            if head == "log" and lowered.startswith("log out"):
                return "logs out"
            return self._shell_check_and_scan(line[len(head):])
        if head in {"local", "global"}:
            self.known_locals.update(_WORD.findall(line[len(head):]))
            return None
        if head == "set":
            return self._classify_set(line)
        return f"has a statement starting with '{head}' that is not recognized as read-only"

    def _javascript_reason(self, statement: str) -> Tuple[str, Optional[str]]:
        """Replace an allowed browser JavaScript call (Chrome ``execute <tab> javascript``, Safari ``do JavaScript ... in <tab>``) with a neutral token, or report why it is not allowed. The JavaScript must be one literal string, or a variable this script set once to one literal string, and must pass the JavaScript read-only check."""
        application = self.apps[-1] if self.apps else ""
        pattern = _CHROME_EXECUTE if application == "google chrome" else _SAFARI_DO_JAVASCRIPT if application == "safari" else None
        if pattern is None:
            return statement, None
        for _ in range(8):
            match = pattern.search(statement)
            if not match:
                loose = _CHROME_EXECUTE_ANY if application == "google chrome" else _SAFARI_DO_JAVASCRIPT_ANY
                if loose.search(statement):
                    return statement, "runs JavaScript that is not a single literal string"
                return statement, None
            tab_problem = self._expression_reason(match.group("tab"))
            if tab_problem:
                return statement, tab_problem
            token = match.group("code")
            code = self._literal_for(token) if token.startswith('"') else self.js_literals.get(token)
            if code is None:
                return statement, f"runs JavaScript held in '{token}', which is not a single literal string"
            if self.javascript_is_read_only is None:
                return statement, "runs JavaScript, which cannot be checked here"
            verdict = self.javascript_is_read_only(code)
            if not verdict.is_read_only:
                return statement, f"runs JavaScript that is not provably read-only ({verdict.reason})"
            statement = statement[: match.start()] + "jsresult" + statement[match.end():]
        return statement, "runs more JavaScript calls in one statement than are checked"

    def _shell_check_and_scan(self, expression: str) -> Optional[str]:
        expression, javascript_problem = self._javascript_reason(expression)
        if javascript_problem:
            return javascript_problem
        expression, shell_problem = self._shell_reason(expression)
        return shell_problem or self._expression_reason(expression)

    def _condition_reason(self, condition: str) -> Optional[str]:
        condition = re.sub(r"\bthen\b\s*$", "", condition.strip(), flags=re.IGNORECASE)
        return self._shell_check_and_scan(condition)

    def _classify_if(self, line: str) -> Optional[str]:
        body = line[2:].strip()
        match = re.match(r"^(.*?)\bthen\b\s*(.*)$", body, re.IGNORECASE)
        if not match:
            return "has an 'if' without 'then'"
        condition, remainder = match.group(1), match.group(2).strip()
        reason = self._shell_check_and_scan(condition)
        if reason:
            return reason
        if remainder:
            return self.classify_line(remainder)
        self.blocks.append("if")
        return None

    def _classify_repeat(self, line: str) -> Optional[str]:
        rest = line[len("repeat"):].strip()
        lowered = rest.lower()
        with_match = re.match(r"^with\s+([A-Za-z_][A-Za-z0-9_]*)\s+(in|from)\s+(.*)$", rest, re.IGNORECASE)
        if with_match:
            self.known_locals.add(with_match.group(1))
            self.blocks.append("repeat")
            return self._shell_check_and_scan(with_match.group(3))
        if lowered == "" or re.fullmatch(r"(while|until)\s+.+|\S+\s+times?", lowered):
            self.blocks.append("repeat")
            return self._shell_check_and_scan(rest)
        return "has a 'repeat' form that is not recognized"

    def _classify_tell(self, line: str) -> Optional[str]:
        body = line[len("tell"):].strip()
        match = re.match(r'^(application\s+"__STR(\d+)__")\s*(?:to\s+(.*))?$', body, re.IGNORECASE)
        if match:
            application = _unescape(self.literals[int(match.group(2))]).strip().lower()
            if application not in READ_ORIENTED_APPLICATIONS:
                return f"talks to '{application}', which is not on the read-oriented application list"
            if application in VOCABULARY_REQUIRED_APPLICATIONS and self._vocabulary(application) is None:
                return f"talks to '{application}', whose scripting dictionary could not be read"
            inline = match.group(3)
        else:
            # Inside an application block, `tell <object>` talks to a part of that same application (a process, a calendar, a window), never to another application. The target must start with a term from the application's own dictionary and must not mention a variable of the script, because a variable could hold a different application.
            vocabulary = self._current_vocabulary()
            if vocabulary is None:
                return "tells something other than a named application"
            nested = re.match(r"^(?P<target>.+?)(?:\s+to\s+(?P<inline>.+))?$", body, re.IGNORECASE)
            target = nested.group("target") if nested else ""
            if not target or not self._starts_with_term(target, vocabulary) or _words(target) & {word.lower() for word in self.known_locals}:
                return "tells something other than a named application or a plain part of one"
            target_problem = self._expression_reason(target)
            if target_problem:
                return target_problem
            application = self.apps[-1]
            inline = nested.group("inline") if nested else None
        self._open_tell(application)
        if not inline:
            return None
        depth_with_tell = len(self.blocks)
        reason = self.classify_line(inline)
        if reason is None and len(self.blocks) != depth_with_tell:
            reason = "has an inline 'tell' that opens a block"
        while len(self.blocks) >= depth_with_tell:
            self._close_block()
        return reason

    def _classify_set(self, line: str) -> Optional[str]:
        date_part = _SET_DATE_PART.match(line)
        if date_part:
            if date_part.group(2) not in self.date_locals:
                return f"sets a part of '{date_part.group(2)}', which this script did not assign from a date"
            return self._shell_check_and_scan(date_part.group(3))
        delimiters = _SET_TEXT_DELIMITERS.match(line)
        if delimiters:
            return self._shell_check_and_scan(delimiters.group("value"))
        navigation = _SET_URL.match(line)
        if navigation:
            return self._navigation_reason(navigation.group("tab"), navigation.group("value"))
        match = re.match(r"^set\s+([A-Za-z_][A-Za-z0-9_]*)\s+to\s+(.+)$", line, re.IGNORECASE)
        if not match:
            return "sets something other than a plain variable"
        name, expression = match.group(1), match.group(2)
        in_tell = self._tell_depth() > 0
        if in_tell and name not in self.known_locals:
            vocabulary = self._current_vocabulary()
            if vocabulary is None:
                if not _looks_like_private_variable(name):
                    return f"sets '{name}' inside an application block, where it could be an application property"
            elif name.lower() in vocabulary.names or name.lower() in LANGUAGE_TERMS or name.lower() in MUTATING_WORDS:
                return f"sets '{name}' inside an application block, where it is a term of the application and would change it"
        if not in_tell and name.lower() in MUTATING_WORDS:
            return f"sets '{name}', which is also a command word"
        reason = self._shell_check_and_scan(expression)
        if reason:
            return reason
        was_known = name in self.known_locals
        self.known_locals.add(name)
        literal = self._literal_for(expression)
        if literal is not None and not was_known and self.binding_counts.get(name.lower(), 0) == 1:
            self.js_literals[name] = literal
        else:
            self.js_literals.pop(name, None)
        if _DATE_SOURCE.match(expression.strip()):
            self.date_locals.add(name)
        else:
            self.date_locals.discard(name)
        return None

    def _navigation_reason(self, tab: str, value: str) -> Optional[str]:
        """Allow pointing a browser tab at one plain http or https link written out in the script. A link built from variables or text pieces, or any other scheme, still asks."""
        application = self.apps[-1] if self.apps else ""
        if application not in NAVIGATION_APPLICATIONS:
            return "sets the address of something other than a browser tab"
        tab_problem = self._expression_reason(tab)
        if tab_problem:
            return tab_problem
        link = self._literal_for(value)
        if link is None or not _WEB_LINK.match(link):
            return "sets a tab address to something other than one plain http or https link"
        return None

    def finish(self) -> Optional[str]:
        return "has an unclosed block" if self.blocks else None


def _binding_counts(lines: List[str]) -> Dict[str, int]:
    """How many times each name is bound anywhere in the script (set, repeat with, on error), so a variable held to one literal string can be trusted to still hold it when it is used."""
    counts: Dict[str, int] = {}
    for line in lines:
        for match in _BINDING.finditer(line):
            name = next(group for group in match.groups() if group).lower()
            counts[name] = counts.get(name, 0) + 1
    return counts


def classify_applescript_read_only(
    script: str,
    shell_is_read_only: Callable[[str], bool],
    vocabulary_for: Optional[VocabularyLookup] = None,
    javascript_is_read_only: Optional[JavaScriptCheck] = None,
) -> ReadOnlyVerdict:
    """Return whether ``script`` provably only reads data.

    ``shell_is_read_only`` judges the literal command of each ``do shell script "..."`` (the caller passes the shell risk assessor's check). ``vocabulary_for`` returns an application's scripting dictionary by lower-case name, which lets the check tell a variable from an application term and recognize the application's commands; without it the strict rules without a dictionary apply. ``javascript_is_read_only`` judges the JavaScript a script runs in a browser tab; without it, such a script is not read-only.
    """
    if not isinstance(script, str) or not script.strip():
        return _no("the script is empty")
    masked = _mask_strings_and_comments(script)
    if masked is None:
        return _no("the script has an unterminated string, comment, or raw event code")
    lines, literals = masked
    if not lines:
        return _no("the script has no statements")

    classifier = _Classifier(literals, shell_is_read_only, vocabulary_for, javascript_is_read_only, _binding_counts(lines))
    for line in lines:
        reason = classifier.classify_line(line)
        if reason:
            return _no(f"the line '{_unmask(line, literals)[:80]}' {reason}")
    unfinished = classifier.finish()
    return _no(f"the script {unfinished}") if unfinished else ReadOnlyVerdict(True, "every statement is a recognized read-only form")


def _unmask(line: str, literals: List[str]) -> str:
    return _STRING_TOKEN.sub(lambda match: f'"{literals[int(match.group(1))]}"', line)


__all__ = [
    "MUTATING_WORDS",
    "NAVIGATION_APPLICATIONS",
    "READ_ORIENTED_APPLICATIONS",
    "VOCABULARY_REQUIRED_APPLICATIONS",
    "ReadOnlyVerdict",
    "classify_applescript_read_only",
]
