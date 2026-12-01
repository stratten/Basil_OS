"""Conservative proof that a JavaScript snippet only reads the page and changes nothing.

The snippet is parsed with the tree-sitter JavaScript grammar and every node is checked against an explicit allow-list, the same way `shell_syntax` checks bash. A node type that is not on the list, a name that is not a declared local or a short list of read-only globals, a method that is not on the read-only list, and any parse error make the whole snippet "not read-only", which keeps the normal approval prompt. A false "not read-only" costs one approval click; a false "read-only" would let the page change unasked, so every ambiguity resolves toward the prompt.

"Read-only" means no side effects on the page, the browser, or the network: it cannot click, submit, assign to a property of anything but its own variables, navigate, send a request, store data, or run code from a string. It does not mean the result is harmless to read, and it does not prove the snippet finishes: a loop that never ends can hang the tab but cannot change it. Cookies and web storage are refused because they carry credentials.
"""

from __future__ import annotations

from typing import Dict, FrozenSet, Iterator, List, Optional, Set

import tree_sitter_javascript
from tree_sitter import Language, Node, Parser

from .applescript_read_only_classifier import ReadOnlyVerdict

_LANGUAGE = Language(tree_sitter_javascript.language())

MAX_SOURCE_CHARACTERS = 20_000
MAX_NODES = 10_000

# Global names a snippet may read. Anything else that is not declared inside the snippet is refused, which is what keeps `fetch`, `eval`, `Function`, `XMLHttpRequest`, `setTimeout`, `localStorage`, and the rest out.
SAFE_GLOBALS: FrozenSet[str] = frozenset(
    {
        "document", "window", "location", "navigator", "history", "Array", "Object", "JSON", "Math", "Number", "String", "Boolean", "Date", "RegExp",
        "parseInt", "parseFloat", "isNaN", "isFinite", "encodeURIComponent", "decodeURIComponent", "getComputedStyle", "undefined", "NaN", "Infinity", "arguments",
    }
)

# Functions a snippet may call by bare name.
CALLABLE_GLOBALS: FrozenSet[str] = frozenset(
    {"parseInt", "parseFloat", "isNaN", "isFinite", "encodeURIComponent", "decodeURIComponent", "getComputedStyle", "String", "Number", "Boolean", "Array"}
)

# On these objects only the listed methods may be called, so a name that is harmless on a string (`replace`) cannot be reused on `location` to navigate, and `window.find` cannot select text.
GLOBAL_OBJECT_METHODS: Dict[str, FrozenSet[str]] = {
    "document": frozenset({"querySelector", "querySelectorAll", "getElementById", "getElementsByClassName", "getElementsByTagName", "getElementsByName", "elementFromPoint"}),
    "window": frozenset({"getComputedStyle"}),
    "location": frozenset(),
    "history": frozenset(),
    "navigator": frozenset(),
    "Array": frozenset({"from", "isArray", "of"}),
    "Object": frozenset({"keys", "values", "entries", "fromEntries"}),
    "JSON": frozenset({"stringify", "parse"}),
    "Math": frozenset(
        {"abs", "ceil", "floor", "round", "trunc", "sign", "min", "max", "pow", "sqrt", "cbrt", "exp", "log", "log2", "log10", "hypot", "random", "sin", "cos", "tan", "atan", "atan2"}
    ),
    "Number": frozenset({"isInteger", "isFinite", "isNaN", "isSafeInteger", "parseFloat", "parseInt"}),
    "String": frozenset({"fromCharCode", "fromCodePoint"}),
    "Date": frozenset({"now", "parse", "UTC"}),
    "RegExp": frozenset({"escape"}),
}

# Methods that read or compute and leave their receiver alone, whichever object they are called on.
SAFE_METHODS: FrozenSet[str] = frozenset(
    {
        # Finding and reading elements.
        "querySelector", "querySelectorAll", "getElementById", "getElementsByClassName", "getElementsByTagName", "getElementsByName", "closest", "matches", "contains",
        "getAttribute", "getAttributeNames", "hasAttribute", "getBoundingClientRect", "compareDocumentPosition", "getPropertyValue", "item",
        # Strings and regular expressions.
        "at", "charAt", "charCodeAt", "codePointAt", "concat", "endsWith", "includes", "indexOf", "lastIndexOf", "localeCompare", "match", "matchAll", "normalize",
        "padEnd", "padStart", "repeat", "replace", "replaceAll", "search", "slice", "split", "startsWith", "substring", "substr", "toLowerCase", "toUpperCase",
        "toLocaleLowerCase", "toLocaleUpperCase", "trim", "trimStart", "trimEnd", "test", "exec", "toFixed", "toPrecision", "toString", "valueOf",
        # Arrays, which these methods return new copies of or only read.
        "entries", "every", "filter", "find", "findIndex", "findLast", "findLastIndex", "flat", "flatMap", "forEach", "join", "keys", "map", "reduce", "reduceRight", "some", "values",
        # Dates.
        "getTime", "getFullYear", "getMonth", "getDate", "getDay", "getHours", "getMinutes", "getSeconds", "getMilliseconds", "getTimezoneOffset", "toISOString",
        "toLocaleDateString", "toLocaleTimeString", "toLocaleString",
    }
)

# Methods that change the array they are called on. They are allowed only on an array this snippet created itself, because changing a page's own array is a change to the page.
LOCAL_ONLY_MUTATORS: FrozenSet[str] = frozenset({"push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill"})

# Calls that return a brand new array, so the result belongs to the snippet.
FRESH_ARRAY_PRODUCERS: FrozenSet[str] = frozenset({"from", "map", "filter", "slice", "concat", "keys", "values", "entries", "split", "flat", "flatMap", "match", "of"})

# Property names that are never read, whatever the object: they reach code execution, or credentials.
FORBIDDEN_PROPERTIES: FrozenSet[str] = frozenset(
    {"constructor", "prototype", "__proto__", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__", "cookie", "localStorage", "sessionStorage", "indexedDB", "caches"}
)

CONSTRUCTIBLE: FrozenSet[str] = frozenset({"Date", "RegExp"})

# Objects whose own methods navigate or reload, so even a method that is read-only on a string must not be called on them.
NAVIGATION_OBJECTS: FrozenSet[str] = frozenset({"location", "window.location", "document.location", "history", "window.history"})

ALLOWED_NODE_TYPES: FrozenSet[str] = frozenset(
    {
        "program", "comment", "empty_statement", "expression_statement", "statement_block", "lexical_declaration", "variable_declaration", "variable_declarator",
        "return_statement", "if_statement", "else_clause", "for_statement", "for_in_statement", "break_statement", "continue_statement", "try_statement", "catch_clause",
        "finally_clause", "throw_statement", "function_expression", "function_declaration", "arrow_function", "formal_parameters", "identifier", "shorthand_property_identifier",
        "property_identifier", "member_expression", "subscript_expression", "call_expression", "arguments", "new_expression", "assignment_expression",
        "augmented_assignment_expression", "update_expression", "unary_expression", "binary_expression", "ternary_expression", "parenthesized_expression",
        "sequence_expression", "array", "object", "pair", "spread_element", "string", "string_fragment", "escape_sequence", "template_string", "template_substitution",
        "regex", "regex_pattern", "regex_flags", "number", "true", "false", "null", "undefined", "this", "optional_chain",
    }
)


def _no(reason: str) -> ReadOnlyVerdict:
    return ReadOnlyVerdict(False, reason)


def _iter_nodes(root: Node) -> Iterator[Node]:
    """Every node under `root`, itself included, parents before children. Iterative, so a deeply nested snippet cannot exhaust the Python stack."""
    stack = [root]
    while stack:
        node = stack.pop()
        yield node
        stack.extend(reversed(node.children))


def _text(node: Optional[Node]) -> str:
    return node.text.decode("utf-8", "replace") if node is not None and node.text is not None else ""


def _has_token(node: Node, token: str) -> bool:
    return any(not child.is_named and child.type == token for child in node.children)


class _Checker:
    def __init__(self, nodes: List[Node]) -> None:
        self.nodes = nodes
        self.declared: Set[str] = set()
        self.function_names: Set[str] = set()
        self.assigned: Set[str] = set()
        self.fresh_arrays: Set[str] = set()

    def _collect_bindings(self) -> Optional[str]:
        for node in self.nodes:
            kind = node.type
            if kind == "variable_declarator":
                name = node.child_by_field_name("name")
                if name is None or name.type != "identifier":
                    return "declares a variable with a pattern, which is not recognized as read-only"
                self.declared.add(_text(name))
                value = node.child_by_field_name("value")
                if value is not None and value.type in {"function_expression", "arrow_function"}:
                    self.function_names.add(_text(name))
            elif kind == "function_declaration":
                name = node.child_by_field_name("name")
                if name is not None:
                    self.declared.add(_text(name))
                    self.function_names.add(_text(name))
            elif kind == "function_expression":
                name = node.child_by_field_name("name")
                if name is not None:
                    self.declared.add(_text(name))
            elif kind == "formal_parameters":
                for child in node.named_children:
                    if child.type != "identifier":
                        return "has a function parameter that is not a plain name"
                    self.declared.add(_text(child))
            elif kind == "arrow_function":
                parameter = node.child_by_field_name("parameter")
                if parameter is not None:
                    self.declared.add(_text(parameter))
            elif kind == "catch_clause":
                parameter = node.child_by_field_name("parameter")
                if parameter is not None:
                    if parameter.type != "identifier":
                        return "has a catch parameter that is not a plain name"
                    self.declared.add(_text(parameter))
            elif kind == "for_in_statement":
                left = node.child_by_field_name("left")
                if left is None or left.type != "identifier":
                    return "has a for loop over something other than a plain name"
                if node.child_by_field_name("kind") is not None:
                    self.declared.add(_text(left))
                else:
                    self.assigned.add(_text(left))
            elif kind in {"assignment_expression", "augmented_assignment_expression"}:
                left = node.child_by_field_name("left")
                if left is None or left.type != "identifier":
                    return "assigns to something other than a variable of its own"
                self.assigned.add(_text(left))
            elif kind == "update_expression":
                argument = node.child_by_field_name("argument")
                if argument is None or argument.type != "identifier":
                    return "increments something other than a variable of its own"
                self.assigned.add(_text(argument))
        for name in sorted(self.assigned):
            if name not in self.declared:
                return f"assigns to '{name}', which it did not declare"
            if name in self.function_names:
                return f"reassigns the function '{name}'"
        for node in self.nodes:
            if node.type == "variable_declarator":
                name = _text(node.child_by_field_name("name"))
                value = node.child_by_field_name("value")
                if value is not None and name not in self.assigned and self._is_fresh_array(value):
                    self.fresh_arrays.add(name)
        return None

    def _is_fresh_array(self, node: Node) -> bool:
        """True when the node is an array this snippet owns: a literal, a call that returns a new array, or a variable bound to one and never reassigned."""
        if node.type == "array":
            return True
        if node.type == "identifier":
            return _text(node) in self.fresh_arrays
        if node.type == "parenthesized_expression" and node.named_children:
            return self._is_fresh_array(node.named_children[0])
        if node.type != "call_expression":
            return False
        callee = node.child_by_field_name("function")
        if callee is None or callee.type != "member_expression":
            return False
        method = _text(callee.child_by_field_name("property"))
        if method in {"call", "apply"}:
            inner = callee.child_by_field_name("object")
            return inner is not None and inner.type == "member_expression" and _text(inner.child_by_field_name("property")) in FRESH_ARRAY_PRODUCERS
        return method in FRESH_ARRAY_PRODUCERS

    def _call_reason(self, node: Node) -> Optional[str]:
        callee = node.child_by_field_name("function")
        if callee is None:
            return "makes a call that is not recognized as read-only"
        if callee.type == "identifier":
            name = _text(callee)
            if name in self.function_names or name in CALLABLE_GLOBALS:
                return None
            return f"calls '{name}', which is not on the read-only list"
        if callee.type == "parenthesized_expression":
            inner = callee.named_children[0] if callee.named_children else None
            if inner is not None and inner.type in {"function_expression", "arrow_function"}:
                return None
            return "calls a computed value"
        if callee.type in {"function_expression", "arrow_function"}:
            return None
        if callee.type != "member_expression":
            return "calls a computed value"
        receiver = callee.child_by_field_name("object")
        method = _text(callee.child_by_field_name("property"))
        receiver_text = _text(receiver)
        if receiver_text in NAVIGATION_OBJECTS:
            return f"calls '{method}' on {receiver_text}, which can navigate the page"
        if receiver is not None and receiver.type == "identifier" and receiver_text in GLOBAL_OBJECT_METHODS:
            if method in GLOBAL_OBJECT_METHODS[receiver_text]:
                return None
            return f"calls '{receiver_text}.{method}', which is not on the read-only list"
        if method in SAFE_METHODS:
            return None
        if method in LOCAL_ONLY_MUTATORS:
            if receiver is not None and self._is_fresh_array(receiver):
                return None
            return f"calls '{method}' on something other than an array it created, which could change the page"
        if method in {"call", "apply"}:
            inner = receiver
            if inner is not None and inner.type == "member_expression" and _text(inner.child_by_field_name("property")) in SAFE_METHODS:
                inner_receiver = _text(inner.child_by_field_name("object"))
                if inner_receiver in NAVIGATION_OBJECTS:
                    return f"calls a method of {inner_receiver}, which can navigate the page"
                return None
            return f"uses '{method}' to call something that is not on the read-only list"
        return f"calls '{method}', which is not on the read-only list"

    def check(self) -> Optional[str]:
        problem = self._collect_bindings()
        if problem:
            return problem
        for node in self.nodes:
            if node.is_named and node.type not in ALLOWED_NODE_TYPES:
                return f"uses {node.type.replace('_', ' ')}, which is not recognized as read-only"
            reason = self._node_reason(node)
            if reason:
                return reason
        return None

    def _node_reason(self, node: Node) -> Optional[str]:
        kind = node.type
        if kind in {"identifier", "shorthand_property_identifier"}:
            name = _text(node)
            if name not in self.declared and name not in SAFE_GLOBALS:
                return f"uses '{name}', which is not on the read-only list"
        elif kind == "member_expression":
            prop = node.child_by_field_name("property")
            if prop is None or prop.type != "property_identifier":
                return "reads a property that is not a plain name"
            if _text(prop) in FORBIDDEN_PROPERTIES:
                return f"reads '{_text(prop)}', which is not allowed"
        elif kind == "subscript_expression":
            index = node.child_by_field_name("index")
            if index is not None and index.type == "string" and _text(index).strip("'\"`") in FORBIDDEN_PROPERTIES:
                return f"reads '{_text(index).strip(chr(39) + chr(34) + chr(96))}', which is not allowed"
        elif kind == "call_expression":
            return self._call_reason(node)
        elif kind == "new_expression":
            constructor = node.child_by_field_name("constructor")
            if constructor is None or constructor.type != "identifier" or _text(constructor) not in CONSTRUCTIBLE:
                return f"creates '{_text(constructor)}', which is not on the read-only list"
        elif kind == "unary_expression":
            if _text(node.child_by_field_name("operator")) == "delete":
                return "uses delete, which changes an object"
        elif kind in {"function_expression", "arrow_function", "function_declaration"}:
            if _has_token(node, "async") or _has_token(node, "*"):
                return "defines an async or generator function, which is not recognized as read-only"
        elif kind == "for_statement":
            condition = node.child_by_field_name("condition")
            if condition is None or condition.type == "empty_statement":
                return "has a for loop with no end condition"
        return None


def classify_javascript_read_only(source: str) -> ReadOnlyVerdict:
    """Return whether `source` provably only reads the page."""
    if not isinstance(source, str) or not source.strip():
        return _no("the script is empty")
    if len(source) > MAX_SOURCE_CHARACTERS:
        return _no("the script is too long to check")
    try:
        tree = Parser(_LANGUAGE).parse(source.encode("utf-8"))
    except Exception:
        return _no("the script could not be parsed")
    if tree.root_node.has_error:
        return _no("the script has a syntax error or a form the parser does not recognize")
    nodes: List[Node] = []
    for node in _iter_nodes(tree.root_node):
        nodes.append(node)
        if len(nodes) > MAX_NODES:
            return _no("the script is too large to check")
    reason = _Checker(nodes).check()
    return _no(f"the script {reason}") if reason else ReadOnlyVerdict(True, "every JavaScript statement is a recognized read-only form")


__all__ = ["classify_javascript_read_only"]
