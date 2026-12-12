"""Thin async wrapper around the `mcp` SDK's streamable-HTTP client.

This service owns three concerns and nothing else:

  1. Establish an MCP session against a remote streamable-HTTP server,
     optionally with an OAuth bearer token, or against a local stdio
     server that Basil launches itself (``basil-stdio://<id>``; see
     ``stdio_transport.py``).
  2. Expose ``list_tools`` and ``call_tool`` that always return the
     normalized envelope shape from ``error_normalizer`` so callers
     never have to reason about which exception class came out of the
     SDK.
  3. Be safe to call concurrently from many agent runs without leaking
     transports.

It does NOT own:

  * OAuth (see ``oauth_coordinator.py``)
  * Token storage (the Swift Keychain bridge owns that)
  * Approval policy (the ``external_catalog`` agent tool owns that)
  * Audit logging (the agent tool calls into ``MCPCallLogRepository``
    after this service returns)

Lifetime model: per call. The MCP ``ClientSession`` is bound to the
transport's async-context lifetime, so attempting to cache a "live"
session across distinct asyncio tasks is incorrect by design. Each
``list_tools`` / ``call_tool`` opens its own short-lived session,
performs initialize() + the operation, and closes. The cost is one
extra HTTP roundtrip per call, which is negligible relative to the
agent latencies these tools sit inside, and it eliminates an entire
class of "stale stream" bugs.
"""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any, Dict, List, Optional

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client
from mcp.shared._httpx_utils import create_mcp_http_client

from .error_normalizer import (
    ERROR_KIND_AUTH_EXPIRED,
    ERROR_KIND_PERMISSION_DENIED,
    ERROR_KIND_RATE_LIMITED,
    ERROR_KIND_SERVER_ERROR,
    make_envelope,
    make_success,
    normalize_call_tool_result,
    normalize_exception,
)
from .server_icon import attach_server_icon, serialize_icons
from .stdio_transport import connection_id_from_url, is_stdio_url, load_stdio_spec, run_stdio_session

logger = logging.getLogger(__name__)


_LOGGED_HTTP_BODY_LIMIT = 500
"""Most characters of a rejected request's response body that go into the log. An error body is a short JSON object; the limit stops a server that answers with a web page from filling the log."""

_LOGGED_RESPONSE_HEADERS = frozenset({"www-authenticate", "retry-after", "content-type", "x-request-id", "x-trace-id"})
"""The response headers worth keeping when a request is rejected. A fixed list keeps cookies and vendor headers out of the log."""

_SECRET_PATTERNS = (
    (re.compile(r"ya29\.[\w.-]+"), "REDACTED"),
    (re.compile(r"\b1//[\w-]{10,}"), "REDACTED"),
    (re.compile(r"eyJ[\w-]+\.[\w-]+\.[\w-]+"), "REDACTED"),
    (re.compile(r"\bbearer\s+(?![\w-]+=)[\w.~+/=-]{16,}", re.IGNORECASE), "Bearer REDACTED"),
    (re.compile(r"""((?:access_token|refresh_token|id_token|client_secret|code_verifier|api_key)["']?\s*[:=]\s*["']?)[^"'&\s,}]+""", re.IGNORECASE), r"\1REDACTED"),
)
"""Shapes a credential takes in an error body or header: a Google access token (``ya29.``), a Google refresh token (``1//``), a JSON web token, a bearer value, and the value of a credential field in JSON or a query string. The ``code`` field is left alone on purpose, because Google's error body carries its HTTP status there and that is the detail being kept."""


def redact_http_failure_text(text: str, limit: int = _LOGGED_HTTP_BODY_LIMIT) -> str:
    """Return ``text`` on one line, with anything shaped like a credential replaced and the result cut to ``limit`` characters.

    Credentials are replaced before the cut, so a token that straddles the limit is never left half showing.
    """
    redacted = " ".join(str(text or "").split())
    for pattern, replacement in _SECRET_PATTERNS:
        redacted = pattern.sub(replacement, redacted)
    return redacted[:limit]


async def _log_rejected_http_response(response: httpx.Response) -> None:
    """Log what a server answered when it refused a request the MCP SDK made.

    The SDK raises on a 4xx or 5xx before it reads the body, so the exception that reaches Basil carries only the status and the reason Google gave is gone. Reading the body here, as the response arrives, keeps it. A 401, a 403 or a server error is logged at warning level. Other refusals are expected on ordinary calls, such as a 405 for a server that does not offer the optional event stream, so they are logged at debug level only.
    """
    if response.status_code < 400:
        return
    try:
        await response.aread()
        body = redact_http_failure_text(response.text)
    except Exception as exc:  # the log line must never turn a refusal into a different failure
        body = f"<body unreadable: {type(exc).__name__}>"
    request = response.request
    headers = {key: redact_http_failure_text(value, 300) for key, value in response.headers.items() if key.lower() in _LOGGED_RESPONSE_HEADERS}
    level = logging.WARNING if response.status_code in (401, 403) or response.status_code >= 500 else logging.DEBUG
    logger.log(
        level,
        "MCP server refused a request: %s %s://%s%s status=%d headers=%r body=%r",
        request.method,
        request.url.scheme,
        request.url.host,
        request.url.path,
        response.status_code,
        headers,
        body,
    )


def _logging_http_client_factory(
    headers: Optional[Dict[str, str]] = None,
    timeout: Optional[httpx.Timeout] = None,
    auth: Optional[httpx.Auth] = None,
) -> httpx.AsyncClient:
    """The MCP SDK's own HTTP client, with the refusal log attached. The URL is logged without its query string, so nothing sent there reaches the log."""
    client = create_mcp_http_client(headers=headers, timeout=timeout, auth=auth)
    client.event_hooks["response"].append(_log_rejected_http_response)
    return client


DEFAULT_TIMEOUT_SECONDS = 30.0
"""Per-operation deadline for list_tools/call_tool. Wall-clock, not
per-roundtrip; covers transport open + initialize + the call itself.
Chosen to match typical user-facing AgentTask latency budgets."""


_LOCAL_SENTINEL_PREFIX = "basil-local://"
"""URL prefix that routes a connection to an in-process MCP server
inside the Basil backend instead of opening an HTTP transport. Today
the only registered local server is ``basil-local://slack``; any
future embedded MCP servers should reuse this same prefix and be
deferred-imported in :meth:`MCPClientService._dispatch_local`."""


def tool_catalog_entry(tool: Any) -> Dict[str, Any]:
    """One tool of a server's catalog, as the connection records cache it.

    ``is_destructive_hint`` is the server's own ``destructiveHint`` annotation, or ``None`` when the server did not declare one. The MCP spec treats a missing hint as destructive for any tool that is not read-only, so the absence is kept as ``None`` rather than ``False``, and callers act only on an explicit ``True``.
    """
    annotations = getattr(tool, "annotations", None)
    declared_destructive = getattr(annotations, "destructiveHint", None) if annotations else None
    return {
        "name": tool.name,
        "description": tool.description,
        "input_schema": tool.inputSchema or {},
        "is_read_only_hint": bool(getattr(annotations, "readOnlyHint", False)) if annotations else False,
        "is_destructive_hint": declared_destructive if isinstance(declared_destructive, bool) else None,
    }


class MCPClientService:
    """Stateless dispatcher for remote MCP operations."""

    def __init__(self, default_timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS):
        self.default_timeout_seconds = default_timeout_seconds

    async def list_tools(
        self,
        server_url: str,
        access_token: Optional[str] = None,
        *,
        timeout_seconds: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Return the live tool catalog for ``server_url``.

        Success envelope payload shape::

            {
              "server": {"name": str, "version": str, "protocol": str,
                         "icons": [...as advertised...], "icons_advertised": bool,
                         "icon_data_url": str|None},
              "tools": [
                {"name": str, "description": str|None,
                 "input_schema": dict, "is_read_only_hint": bool,
                 "is_destructive_hint": bool|None},
                ...
              ]
            }

        Sentinel URLs of the form ``basil-local://<name>`` short-circuit
        to an in-process server module via :meth:`_dispatch_local` and
        never touch the streamable-HTTP transport.
        """
        if self._routes_to_local_server(server_url):
            return await self._dispatch_local(
                server_url=server_url,
                access_token=access_token,
                timeout_seconds=timeout_seconds,
                op="list_tools",
            )

        async def _op(session: ClientSession) -> Dict[str, Any]:
            init = await session.initialize()
            tools_result = await session.list_tools()
            tools_payload: List[Dict[str, Any]] = []
            for tool in tools_result.tools:
                tools_payload.append(tool_catalog_entry(tool))
            return {
                "server": {
                    "name": getattr(init.serverInfo, "name", None),
                    "version": getattr(init.serverInfo, "version", None),
                    "protocol": getattr(init, "protocolVersion", None),
                    # Optional MCP server usage guidance. Secret-free; captured so
                    # routing surfaces can identify which system this connection
                    # serves. getattr keeps this safe across SDK versions and the
                    # local-sentinel path that may not set it.
                    "instructions": getattr(init, "instructions", None),
                    # The icons the server advertises, as plain data. The icon
                    # itself is fetched and checked after the session closes.
                    "icons": serialize_icons(getattr(init.serverInfo, "icons", None)),
                },
                "tools": tools_payload,
            }

        envelope = await self._run_in_session(
            server_url=server_url,
            access_token=access_token,
            timeout_seconds=timeout_seconds,
            op=_op,
            envelope_success=True,
        )
        # Outside the session deadline, so a slow icon host cannot fail a connection check. Never raises.
        await attach_server_icon(envelope)
        return envelope

    async def call_tool(
        self,
        server_url: str,
        tool_name: str,
        arguments: Dict[str, Any],
        access_token: Optional[str] = None,
        *,
        timeout_seconds: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Invoke a remote MCP tool and return the normalized envelope.

        On success the envelope's ``result`` is what
        ``normalize_call_tool_result`` produces (text + structured
        content). On any exception or server-flagged failure, the
        envelope is the standard error shape.

        Sentinel URLs of the form ``basil-local://<name>`` short-circuit
        to an in-process server module via :meth:`_dispatch_local` and
        return its already-normalized envelope as-is.
        """
        if self._routes_to_local_server(server_url):
            return await self._dispatch_local(
                server_url=server_url,
                access_token=access_token,
                timeout_seconds=timeout_seconds,
                op="call_tool",
                tool_name=tool_name,
                arguments=arguments,
            )

        async def _op(session: ClientSession) -> Any:
            await session.initialize()
            return await session.call_tool(tool_name, arguments)

        result_or_envelope = await self._run_in_session(
            server_url=server_url,
            access_token=access_token,
            timeout_seconds=timeout_seconds,
            op=_op,
            envelope_success=False,
        )
        if isinstance(result_or_envelope, dict) and result_or_envelope.get("ok") is False:
            return result_or_envelope
        return normalize_call_tool_result(result_or_envelope)

    @staticmethod
    def _routes_to_local_server(server_url: str) -> bool:
        """True for ``basil-local://`` URLs, and for Google's Gmail MCP URL while Gmail is served by the Gmail API.

        The check is deferred-imported and cheap, so non-Gmail traffic pays nothing for it.
        """
        if server_url.startswith(_LOCAL_SENTINEL_PREFIX):
            return True
        from .oauth_coordinator import is_google_gmail_mcp_url

        if not is_google_gmail_mcp_url(server_url):
            return False
        from .gmail_local_server.transport import gmail_uses_direct_api

        return gmail_uses_direct_api()

    async def _dispatch_local(
        self,
        *,
        server_url: str,
        access_token: Optional[str],
        timeout_seconds: Optional[float],
        op: str,
        tool_name: Optional[str] = None,
        arguments: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Dispatch a list_tools / call_tool to an in-process MCP server.

        The server module is identified by the URL host segment after
        the ``basil-local://`` prefix and is **deferred-imported** so
        idle Basil never pays the import cost. Each in-process server
        is responsible for returning a fully normalized envelope; this
        method only enforces the wall-clock deadline and translates
        timeouts / unexpected exceptions into the standard envelope
        shape, mirroring the remote dispatch error contract.
        """
        target = (
            server_url[len(_LOCAL_SENTINEL_PREFIX) :].split("/", 1)[0]
            if server_url.startswith(_LOCAL_SENTINEL_PREFIX)
            else "gmail"
        )
        deadline = timeout_seconds if timeout_seconds is not None else self.default_timeout_seconds

        try:
            if target == "gmail":
                # Deferred import, as for Slack. This is Google's hosted Gmail URL
                # served by the Gmail API instead; see gmail_local_server/__init__.py.
                from .gmail_local_server.server import call_tool as gmail_call
                from .gmail_local_server.server import verified_list_tools as gmail_list

                if op == "list_tools":
                    # Asks Google to confirm the token, so a connection check proves the sign-in works, not only that the catalog loads.
                    return await asyncio.wait_for(gmail_list(access_token=access_token), timeout=deadline)
                return await asyncio.wait_for(
                    gmail_call(
                        tool_name=tool_name or "",
                        arguments=arguments or {},
                        access_token=access_token,
                    ),
                    timeout=deadline,
                )
            if target == "slack":
                # Deferred import: the Slack tooling pulls in slack_sdk +
                # pydantic schemas, which we don't want loaded until the
                # first time a Slack connection is actually exercised.
                from .slack_local_server import call_tool as slack_call
                from .slack_local_server import list_tools as slack_list

                if op == "list_tools":
                    # Local list_tools returns the bare catalog payload,
                    # parallel to the remote ``_op`` returning its dict
                    # before ``_run_in_session`` wraps it. Wrap here so
                    # the local and remote ``list_tools`` envelope shape
                    # is identical at the call site.
                    catalog = await asyncio.wait_for(
                        slack_list(access_token=access_token),
                        timeout=deadline,
                    )
                    return make_success(catalog)
                if op == "call_tool":
                    # Local call_tool already returns a normalized envelope
                    # (success or error), so pass it through unchanged to
                    # match the remote ``call_tool`` post-normalization.
                    return await asyncio.wait_for(
                        slack_call(
                            tool_name=tool_name or "",
                            arguments=arguments or {},
                            access_token=access_token,
                        ),
                        timeout=deadline,
                    )
                return make_envelope(
                    kind=ERROR_KIND_SERVER_ERROR,
                    message=f"Unsupported local op {op!r}.",
                    retryable=False,
                    raw={"server_url": server_url},
                )

            return make_envelope(
                kind=ERROR_KIND_SERVER_ERROR,
                message=f"Unknown local MCP server: {target!r}.",
                retryable=False,
                raw={"server_url": server_url},
            )
        except asyncio.TimeoutError:
            from .error_normalizer import ERROR_KIND_TIMEOUT

            return make_envelope(
                kind=ERROR_KIND_TIMEOUT,
                message=f"Local MCP {op} timed out after {deadline:.1f}s",
                retryable=True,
                raw={"server_url": server_url, "tool_name": tool_name},
            )
        except Exception as exc:
            logger.exception("Local MCP dispatch failed for %s op=%s", server_url, op)
            return make_envelope(
                kind=ERROR_KIND_SERVER_ERROR,
                message=f"Local MCP dispatch failed: {type(exc).__name__}: {exc}",
                retryable=False,
                raw={"server_url": server_url, "tool_name": tool_name, "exc_type": type(exc).__name__},
            )

    async def _run_in_session(
        self,
        *,
        server_url: str,
        access_token: Optional[str],
        timeout_seconds: Optional[float],
        op,
        envelope_success: bool,
    ) -> Any:
        """Open transport+session, run ``op(session)``, normalize errors.

        ``envelope_success=True`` wraps the operation's return value in
        a ``make_success`` envelope. ``False`` returns the raw value
        (used by ``call_tool`` so its caller can run
        ``normalize_call_tool_result`` on the SDK's result object).
        """
        deadline = timeout_seconds if timeout_seconds is not None else self.default_timeout_seconds
        if is_stdio_url(server_url):
            # A local server Basil launches itself: no token, no HTTP preflight.
            spec = load_stdio_spec(server_url)
            if spec is None:
                return make_envelope(
                    kind=ERROR_KIND_SERVER_ERROR,
                    message="This local server is no longer set up in Basil.",
                    retryable=False,
                    user_action_required="Remove it from Settings → Connections and add it again.",
                    raw={"server_url": server_url},
                )
            return await run_stdio_session(
                spec,
                op,
                timeout_seconds=deadline,
                envelope_success=envelope_success,
                connection_id=connection_id_from_url(server_url),
            )
        headers = self._build_auth_headers(access_token)

        try:
            preflight_envelope = await self._preflight_initialize(
                server_url=server_url,
                headers=headers,
                timeout_seconds=min(deadline, 10.0),
            )
            if preflight_envelope is not None:
                return preflight_envelope

            async def _run() -> Any:
                async with streamablehttp_client(server_url, headers=headers, httpx_client_factory=_logging_http_client_factory) as transport:
                    read_stream, write_stream, _close_meta = transport
                    async with ClientSession(read_stream, write_stream) as session:
                        return await op(session)

            value = await asyncio.wait_for(_run(), timeout=deadline)
        except asyncio.TimeoutError as exc:
            from .error_normalizer import ERROR_KIND_TIMEOUT
            return make_envelope(
                kind=ERROR_KIND_TIMEOUT,
                message=f"MCP operation timed out after {deadline:.1f}s",
                retryable=True,
                raw={"server_url": server_url},
            )
        except Exception as exc:
            if access_token and self._looks_like_authenticated_stream_rejection(exc):
                return make_envelope(
                    kind=ERROR_KIND_AUTH_EXPIRED,
                    message=(
                        "MCP server rejected the authenticated stream during dispatch. "
                        "The credential may be invalid, missing scopes, or not entitled for this server."
                    ),
                    retryable=False,
                    user_action_required="Refresh or reconnect this server in Settings → Connections.",
                    raw={
                        "server_url": server_url,
                        "exception_type": type(exc).__name__,
                    },
                )
            return normalize_exception(exc)

        return make_success(value) if envelope_success else value

    @staticmethod
    def _looks_like_authenticated_stream_rejection(exc: Exception) -> bool:
        """Detect SDK-obscured auth rejection after stream initialization.

        Some streamable-HTTP servers accept ``initialize`` but reject a later
        JSON-RPC request (for example, ``tools/list``) with HTTP 403 in the
        SDK's background writer. The foreground exception then only shows
        ``BrokenResourceError`` from the memory stream. With a bearer token
        present, that is actionable as an auth/scope problem, not an unknown
        crash.
        """
        text = repr(exc)
        return "BrokenResourceError" in text or "BrokenResource" in text

    @staticmethod
    async def _preflight_initialize(
        *,
        server_url: str,
        headers: Optional[Dict[str, str]],
        timeout_seconds: float,
    ) -> Optional[Dict[str, Any]]:
        """Probe the MCP server with a JSON-RPC ``initialize`` POST.

        Returns ``None`` on any 2xx response: the SDK transport will run
        its own ``initialize`` handshake immediately after we return, and
        any session id the server issues to us is discarded (servers
        issue a fresh one to the SDK's session). Returns a normalized
        error envelope on any 4xx/5xx, including the response body and
        diagnostically useful headers in the envelope's ``raw`` so the
        backend log, the audit log, and the agent transcript all see
        what the server actually said.

        The MCP SDK's ``streamablehttp_client`` swallows HTTP 4xx/5xx
        responses as background-writer failures that surface to the
        foreground only as ``anyio`` ``BrokenResourceError`` with no
        body, no headers, and no status code. Doing one explicit
        ``initialize`` POST first is the cheapest way to preserve
        diagnostic detail; the cost is one extra HTTP round-trip per
        operation, well below typical MCP call latency.
        """
        request_headers: Dict[str, str] = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if headers:
            request_headers.update(headers)
        init_request = {
            "jsonrpc": "2.0",
            "id": 0,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "basil-preflight", "version": "1.0.0"},
            },
        }

        try:
            async with httpx.AsyncClient(
                timeout=timeout_seconds, follow_redirects=True
            ) as client:
                resp = await client.post(server_url, json=init_request, headers=request_headers)
        except httpx.TimeoutException:
            logger.debug("MCP preflight initialize timed out for %s", server_url)
            return None
        except httpx.HTTPError as exc:
            logger.debug("MCP preflight initialize transport error for %s: %r", server_url, exc)
            return None

        if resp.status_code < 400:
            logger.debug(
                "MCP preflight initialize ok: url=%s status=%d", server_url, resp.status_code
            )
            return None

        body_preview = (resp.text or "")[:1500]
        # Whitelist a handful of headers that are diagnostically useful
        # without leaking opaque tokens or vendor-specific cookies into
        # the audit log.
        diagnostic_header_keys = {
            "www-authenticate",
            "retry-after",
            "content-type",
            "x-slack-req-id",
            "x-request-id",
            "x-trace-id",
        }
        safe_headers = {
            k: v for k, v in resp.headers.items() if k.lower() in diagnostic_header_keys
        }
        logger.warning(
            "MCP server rejected initialize: url=%s status=%d body=%r headers=%r",
            server_url,
            resp.status_code,
            body_preview,
            safe_headers,
        )
        raw = {
            "server_url": server_url,
            "status_code": resp.status_code,
            "body_preview": body_preview,
            "response_headers": safe_headers,
        }

        if resp.status_code in (401, 407):
            return make_envelope(
                kind=ERROR_KIND_AUTH_EXPIRED,
                message=f"MCP server rejected credentials with HTTP {resp.status_code}",
                retryable=False,
                user_action_required="Refresh or reconnect this server in Settings → Connections.",
                raw=raw,
            )
        if resp.status_code == 403:
            return make_envelope(
                kind=ERROR_KIND_PERMISSION_DENIED,
                message=(
                    f"MCP server refused initialize (HTTP 403): "
                    f"{body_preview or '<empty body>'}"
                ),
                retryable=False,
                raw=raw,
            )
        if resp.status_code == 429:
            return make_envelope(
                kind=ERROR_KIND_RATE_LIMITED,
                message=(
                    f"MCP server is rate-limiting requests (HTTP 429): "
                    f"{body_preview or '<empty body>'}"
                ),
                retryable=True,
                raw=raw,
            )
        if 500 <= resp.status_code < 600:
            return make_envelope(
                kind=ERROR_KIND_SERVER_ERROR,
                message=(
                    f"MCP server error during initialize (HTTP {resp.status_code}): "
                    f"{body_preview or '<empty body>'}"
                ),
                retryable=True,
                raw=raw,
            )
        # Any other 4xx (400/405/410/etc.). Slack returns 400 for
        # unlisted apps with a helpful body string; surface that to the
        # user instead of letting it dissolve into a generic 502.
        return make_envelope(
            kind=ERROR_KIND_SERVER_ERROR,
            message=(
                f"MCP server rejected initialize with HTTP {resp.status_code}: "
                f"{body_preview or '<empty body>'}"
            ),
            retryable=False,
            raw=raw,
        )

    @staticmethod
    def _build_auth_headers(access_token: Optional[str]) -> Optional[Dict[str, str]]:
        """Return a Bearer-token header dict, or None if no token.

        Returning None (rather than {}) lets the SDK skip header-merge
        bookkeeping entirely on the no-auth path used by public MCP
        servers like deepwiki.com.
        """
        if not access_token:
            return None
        return {"Authorization": f"Bearer {access_token}"}
