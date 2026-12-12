"""The page a browser shows when an OAuth sign-in finishes and hands control back to Basil.

The sign-in redirect used to answer with a bare 302 to the ``basil://`` URL. Chrome passes that link to macOS and never loads a page, so the tab kept its loading bar after a successful connection. This page is an ordinary 200 response that says what happened, opens the same ``basil://`` URL, and offers an "Open Basil" link in case the browser asks first or blocks the automatic open.
"""

from __future__ import annotations

import html
import json

from fastapi.responses import HTMLResponse

_PAGE_TEMPLATE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #f4f6fb; color: #111827; font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif; }
main { box-sizing: border-box; width: min(440px, calc(100vw - 32px)); padding: 28px; background: #ffffff; border: 1px solid #c7cfe0; border-radius: 12px; box-shadow: 0 8px 24px rgba(17, 24, 39, 0.12); text-align: center; }
h1 { margin: 0 0 10px; font-size: 20px; }
p { margin: 0 0 18px; font-size: 15px; line-height: 1.45; overflow-wrap: anywhere; }
a.open { display: inline-block; padding: 9px 20px; border-radius: 8px; background: #0047ab; color: #ffffff; font-size: 15px; font-weight: 600; text-decoration: none; }
a.open:hover, a.open:focus-visible { background: #003580; }
.note { margin: 16px 0 0; font-size: 13px; color: #374151; }
</style>
</head>
<body>
<main>
<h1>__HEADING__</h1>
<p>__DETAIL__</p>
<a class="open" id="open-basil" href="__BASIL_URL__" data-basil-url="__BASIL_URL__">Open Basil</a>
<p class="note">If Basil did not come forward by itself, click Open Basil.</p>
</main>
<script>
window.location.href = __BASIL_URL_JSON__;
</script>
</body>
</html>
"""


def render_oauth_callback_page(*, basil_url: str, heading: str, detail: str) -> HTMLResponse:
    """Build the 200 page for one sign-in outcome.

    ``basil_url`` is the complete ``basil://`` URL, already URL-quoted by the caller. ``heading`` and ``detail`` are plain text, which may come from the OAuth provider, so both are HTML-escaped here. The URL is escaped for the two attributes and encoded as a JSON string, with ``<`` written as ``\\u003c``, for the script.
    """
    escaped_url = html.escape(basil_url, quote=True)
    url_json = json.dumps(basil_url).replace("<", "\\u003c")
    body = (
        _PAGE_TEMPLATE
        .replace("__TITLE__", html.escape(heading, quote=True))
        .replace("__HEADING__", html.escape(heading, quote=True))
        .replace("__DETAIL__", html.escape(detail, quote=True))
        .replace("__BASIL_URL_JSON__", url_json)
        .replace("__BASIL_URL__", escaped_url)
    )
    return HTMLResponse(content=body, status_code=200, headers={"Cache-Control": "no-store"})
