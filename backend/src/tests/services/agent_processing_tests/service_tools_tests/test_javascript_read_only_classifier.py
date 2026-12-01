"""Allow and deny corpora for the JavaScript read-only classifier that judges the code an agent runs in a browser tab."""

import pytest

from api.services.agent_processing.tools.safety import javascript_read_only_classifier as javascript_module
from api.services.agent_processing.tools.safety.javascript_read_only_classifier import MAX_SOURCE_CHARACTERS, classify_javascript_read_only

ALLOWED = {
    "page title": "document.title",
    "page address": "location.href",
    "text slice": "document.body.innerText.slice(0, 2000)",
    "collect links in an iife": (
        "(function(){var r=[];document.querySelectorAll('a').forEach(function(a){r.push(a.href)});return JSON.stringify(r)})()"
    ),
    "array from, map, filter, join": "Array.from(document.querySelectorAll('h2')).map(e=>e.innerText.trim()).filter(t=>t.length>0).join('\\n')",
    "classic for loop building an array": "var out=[]; for (var i=0;i<5;i++){ out.push(i*2) } out.join(',')",
    "template string with replace on a string": "var t = `${document.title} - ${location.href.replace('http','https')}`; t",
    "try and catch": "try { document.querySelector('x').textContent } catch (e) { 'none' }",
    "arrow iife with for of": "(() => { const rows = document.querySelectorAll('tr'); const o = []; for (const r of rows) { o.push(r.innerText) } return o.length })()",
    "fresh array from slice call": "var rows=[].slice.call(document.querySelectorAll('tr')); rows.filter(function(x){return x.children[0] && x.children[0].innerText.trim()==='New York'})[0]",
    "regex test and match": "(document.body.innerText.match(/Documents \\((\\d[\\d,]*)\\)/)||[])[1]||'0'",
    "object fallback with optional property": "var e = document.body; (e.closest('label')||{}).innerText",
    "ternary and outerHTML": "(function(){var w=document.querySelector('[id$=\"X\"]'); return w? w.outerHTML.substring(0,2500):'none';})()",
    "computed style read": "getComputedStyle(document.body).getPropertyValue('color')",
    "date arithmetic": "new Date().getFullYear() + '-' + (new Date().getMonth() + 1)",
    "math and parse": "Math.max(parseInt('4', 10), Math.floor(2.5))",
    "dataset read": "Array.from(document.querySelectorAll('[data-asin]')).map(e=>e.dataset.asin).join(',')",
    "sort of an array the script created": "var names = Array.from(document.querySelectorAll('li')).map(function(e){return e.innerText}); names.sort(); names.join(',')",
}

DENIED = {
    "click": ("document.querySelector('button').click()", "click"),
    "assign to location": ("location.href = 'http://example.com'", "assigns"),
    "location replace": ("location.replace('http://example.com')", "location"),
    "location assign": ("window.location.assign('x')", "window.location"),
    "history back": ("history.back()", "history"),
    "window open": ("window.open('http://example.com')", "window.open"),
    "fetch": ("fetch('http://example.com')", "fetch"),
    "eval": ("eval('1')", "eval"),
    "function constructor through a property": ("document.body.constructor.constructor('1')()", "computed value"),
    "constructor read": ("document.body.constructor", "constructor"),
    "function constructor through a subscript": ("var f = document.body['constructor']['constructor']; f('alert(1)')", "constructor"),
    "reassigned local function": ("var f = function(){}; f = document.body.children; f('x')", "reassigns"),
    "cookie": ("document.cookie", "cookie"),
    "local storage": ("localStorage.getItem('a')", "getItem"),
    "local storage read": ("localStorage", "localStorage"),
    "set title": ("document.title = 'x'", "assigns"),
    "set inner html": ("var a = document.body; a.innerHTML = 'x'", "assigns"),
    "style change": ("document.body.style.color='red'", "assigns"),
    "append child": ("document.body.appendChild(document.createElement('div'))", "appendChild"),
    "remove inside a loop": ("document.querySelectorAll('a').forEach(function(a){ a.remove() })", "remove"),
    "push onto a page array": ("document.body.children.push(1)", "push"),
    "call with a page array": ("[].push.call(document.body.children, 1)", "call"),
    "document write": ("document.write('x')", "document.write"),
    "window find": ("window.find('x')", "window.find"),
    "timer": ("setTimeout(function(){},1)", "setTimeout"),
    "xml http request": ("new XMLHttpRequest()", "XMLHttpRequest"),
    "while loop": ("while(true){}", "while"),
    "for without a condition": ("for(;;){}", "no end condition"),
    "async function": ("async function f(){}", "async"),
    "await": ("(async () => { await 1 })()", "async"),
    "delete": ("delete window.a", "delete"),
    "destructuring": ("var {a} = document", "pattern"),
    "undeclared assignment": ("total = 5", "did not declare"),
    "class": ("class A {}", "class"),
    "import": ("import('x')", "computed value"),
    "tagged template call": ("String.raw`x`", "raw"),
    "unknown global": ("process.exit()", "exit"),
    "unknown global read": ("process", "process"),
    "syntax error": ("document.title(", "syntax"),
    "empty": ("", "empty"),
    "blank": ("   \n  ", "empty"),
}


@pytest.mark.parametrize("source", ALLOWED.values(), ids=ALLOWED.keys())
def test_a_read_only_snippet_is_allowed(source):
    verdict = classify_javascript_read_only(source)

    assert verdict.is_read_only, verdict.reason


@pytest.mark.parametrize(("source", "reason_fragment"), DENIED.values(), ids=DENIED.keys())
def test_a_snippet_that_could_change_the_page_is_refused_with_a_reason(source, reason_fragment):
    verdict = classify_javascript_read_only(source)

    assert not verdict.is_read_only
    assert reason_fragment in verdict.reason, verdict.reason


def test_a_snippet_over_the_length_limit_is_refused():
    verdict = classify_javascript_read_only("document.title;" + " " * MAX_SOURCE_CHARACTERS)

    assert not verdict.is_read_only
    assert "too long" in verdict.reason


def test_a_snippet_with_too_many_nodes_is_refused(monkeypatch):
    monkeypatch.setattr(javascript_module, "MAX_NODES", 20)

    verdict = classify_javascript_read_only("[" + ",".join(["1"] * 30) + "]")

    assert not verdict.is_read_only
    assert "too large" in verdict.reason


def test_a_deeply_nested_snippet_is_refused_or_allowed_without_crashing():
    verdict = classify_javascript_read_only("(" * 3000 + "1" + ")" * 3000)

    assert isinstance(verdict.is_read_only, bool)


def test_non_string_input_is_refused():
    assert not classify_javascript_read_only(None).is_read_only  # type: ignore[arg-type]


def test_a_method_that_is_safe_on_a_string_is_not_allowed_on_location():
    assert classify_javascript_read_only("'abc'.replace('a', 'b')").is_read_only
    assert not classify_javascript_read_only("location.replace('b')").is_read_only
    assert classify_javascript_read_only("location.href.replace('http', 'https')").is_read_only
