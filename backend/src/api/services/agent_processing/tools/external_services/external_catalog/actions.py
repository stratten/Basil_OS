"""Action implementations for the external_catalog tool."""

from __future__ import annotations

from typing import Any, Dict, Optional

from api.services.agent_processing.tools.safety.denial_guidance import take_denial_guidance
from api.services.agent_processing.tools.safety.refusal_reason import not_a_user_decision_message, take_refusal_reason

from .approval import ExplanationRequired, request_external_catalog_user_approval
from .audit import record_external_catalog_audit
from .connection_recheck import recheck_flagged_connection
from .auth import (
    default_external_catalog_policy_for_tool,
    find_external_catalog_connection,
    get_external_catalog_mcp_client,
    invalidate_cached_access_token_on_auth_error,
    load_external_catalog_preferences,
    record_connection_auth_rejection,
    resolve_external_catalog_access_token,
    try_generic_oauth_refresh_and_retry,
    try_slack_refresh_and_retry,
)
from .envelopes import (
    make_external_catalog_auth_unavailable,
    make_external_catalog_explanation_required,
    make_external_catalog_needs_reconnect,
    make_external_catalog_not_found,
    make_external_catalog_permission_denied,
)
from .rate_limits import try_rate_limit_wait_and_retry
from .undo_attribution import check_restoration_attribution
from .voice_guard import check_voice_guidance
from .schema_guard import (
    cache_tool_schemas,
    ensure_tool_schema_surfaced,
    mark_tools_surfaced,
)
from api.core.utc_time import utc_now_naive


async def _reject_if_known_needs_reconnect(
    record: Any,
    tool_name: str,
    arguments: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    """Fail fast for a connection already marked ``needs_reconnect``, so a dead token never triggers a Keychain read or a doomed remote call.

    The mark can be wrong, for example when a token request was lost and no refresh could be attempted, and nothing past this point could ever clear it. So the connection is first checked again, with the same check Settings runs, once at a time and not more than about once a minute. A connection that checks out healthy has its mark cleared and the call goes ahead. Reconnect or Check Status in Settings also clears the mark.
    """
    if getattr(record, "last_connection_status", None) != "needs_reconnect":
        return None
    if await recheck_flagged_connection(record.id):
        return None
    started_at = utc_now_naive()
    envelope = make_external_catalog_needs_reconnect(record.friendly_name)
    await record_external_catalog_audit(
        record=record, tool_name=tool_name, arguments=arguments,
        classification="error", envelope=envelope,
        started_at=started_at, completed_at=utc_now_naive(),
    )
    return envelope


async def list_external_catalog_servers() -> Dict[str, Any]:
    prefs = load_external_catalog_preferences()
    servers = []
    for r in prefs.connections.mcp_connections:
        if not r.enabled:
            continue
        servers.append({
            "connection_id": r.id,
            "friendly_name": r.friendly_name,
            "description": r.description,
            "server_url": r.server_url,
            "server_name": r.server_name,
            "server_instructions": r.server_instructions,
            "tool_count": len(r.cached_tools),
        })
    return {"ok": True, "result": {"servers": servers}}


async def describe_external_catalog_server(connection_id: str) -> Dict[str, Any]:
    prefs = load_external_catalog_preferences()
    record = find_external_catalog_connection(prefs, connection_id)
    if record is None:
        return make_external_catalog_not_found(f"No connection with id '{connection_id}'")

    needs_reconnect_envelope = await _reject_if_known_needs_reconnect(
        record, "describe_server", {"connection_id": connection_id}
    )
    if needs_reconnect_envelope is not None:
        return needs_reconnect_envelope

    started_at = utc_now_naive()
    token_outcome = await resolve_external_catalog_access_token(connection_id)
    if not token_outcome.access_token:
        envelope = make_external_catalog_auth_unavailable(token_outcome)
        await record_external_catalog_audit(
            record=record, tool_name="describe_server", arguments={"connection_id": connection_id},
            classification="error", envelope=envelope,
            started_at=started_at, completed_at=utc_now_naive(),
        )
        return envelope

    client = get_external_catalog_mcp_client()
    envelope = await client.list_tools(record.server_url, token_outcome.access_token)
    invalidate_cached_access_token_on_auth_error(connection_id, envelope)
    retry_envelope = await try_slack_refresh_and_retry(
        record=record,
        envelope=envelope,
        redo=lambda refreshed_token: client.list_tools(record.server_url, refreshed_token),
    )
    if retry_envelope is None:
        retry_envelope = await try_generic_oauth_refresh_and_retry(
            record=record,
            envelope=envelope,
            redo=lambda refreshed_token: client.list_tools(record.server_url, refreshed_token),
        )
    if retry_envelope is not None:
        envelope = retry_envelope
    record_connection_auth_rejection(connection_id, envelope)
    rate_retry_envelope = await try_rate_limit_wait_and_retry(
        record=record,
        envelope=envelope,
        redo=lambda: client.list_tools(record.server_url, token_outcome.access_token),
        tool_name="describe_server",
    )
    if rate_retry_envelope is not None:
        envelope = rate_retry_envelope
    classification = "success" if envelope.get("ok") else "error"
    await record_external_catalog_audit(
        record=record, tool_name="describe_server", arguments={"connection_id": connection_id},
        classification=classification, envelope=envelope,
        started_at=started_at, completed_at=utc_now_naive(),
    )
    if envelope.get("ok"):
        result = envelope["result"]
        result["connection_id"] = connection_id
        result["friendly_name"] = record.friendly_name
        result["description"] = record.description
        # A local server that talks to a localhost address without a companion depends on a program Basil does not run; tell the agent how to fix that.
        from .local_server_register import unmanaged_background_program_advice

        advice = unmanaged_background_program_advice(getattr(record, "stdio", None))
        if advice is not None:
            result["advice"] = advice
        # The model has now been shown this connection's full tool surface
        # (names + input schemas). Record that for the run so the call_tool
        # schema guard treats these tools as surfaced and never re-fetches.
        tools = result.get("tools") or []
        mark_tools_surfaced(connection_id, [t.get("name") for t in tools if t.get("name")])
        cache_tool_schemas(connection_id, tools)
        return envelope
    return envelope


async def call_external_catalog_tool(
    connection_id: str,
    tool_name: str,
    arguments: Dict[str, Any],
    purpose: Optional[str] = None,
    details: Optional[str] = None,
) -> Dict[str, Any]:
    """Dispatch one remote tool call. ``purpose`` is the agent's explanation and ``details`` is what it wants the user to read (the text being sent, the items affected) for the approval card. Neither is forwarded to the remote tool."""
    prefs = load_external_catalog_preferences()
    record = find_external_catalog_connection(prefs, connection_id)
    if record is None:
        return make_external_catalog_not_found(f"No connection with id '{connection_id}'")

    needs_reconnect_envelope = await _reject_if_known_needs_reconnect(record, tool_name, arguments)
    if needs_reconnect_envelope is not None:
        return needs_reconnect_envelope

    # Schema-surfacing guard (Locus 3): before dispatching a parameterized tool
    # whose schema the model has not seen this run, validate the supplied
    # arguments against the tool's schema and only bounce with a corrective
    # schema_required envelope when arguments are missing, unknown, or mistyped.
    # Returned before any audit write so this internal handshake never lands in
    # mcp_call_log; returns None (proceed) for surfaced/zero-arg/valid-arg calls
    # and when a live schema fetch is unavailable.
    schema_guard_envelope = await ensure_tool_schema_surfaced(
        record, connection_id, tool_name, arguments=arguments
    )
    if schema_guard_envelope is not None:
        return schema_guard_envelope

    # Restoration tools (for example untrash_thread) must not reverse a change Basil never made, since the user may be editing the same mailbox. Refused before any approval prompt so the user is not asked about it.
    arguments, not_attributed_envelope = await check_restoration_attribution(record, tool_name, arguments)
    if not_attributed_envelope is not None:
        refused_at = utc_now_naive()
        await record_external_catalog_audit(
            record=record, tool_name=tool_name, arguments=arguments,
            classification="skipped", envelope=not_attributed_envelope,
            started_at=refused_at, completed_at=refused_at,
        )
        return not_attributed_envelope

    # The first Gmail draft of a run is answered with the user's writing voice before anything is created or any approval is requested, like the schema guard above, so it is not audited.
    voice_guidance_envelope = await check_voice_guidance(record, tool_name, arguments)
    if voice_guidance_envelope is not None:
        return voice_guidance_envelope

    policy = record.tool_policies.get(tool_name, default_external_catalog_policy_for_tool(record, tool_name))
    started_at = utc_now_naive()

    if policy == "never_allow":
        envelope = make_external_catalog_permission_denied(tool_name, "Policy is 'never_allow'.")
        await record_external_catalog_audit(
            record=record, tool_name=tool_name, arguments=arguments,
            classification="denied", envelope=envelope,
            started_at=started_at, completed_at=utc_now_naive(),
        )
        return envelope

    if policy == "always_ask":
        try:
            approved = await request_external_catalog_user_approval(record, tool_name, arguments, purpose=purpose, **({"details": details} if details else {}))
        except ExplanationRequired:
            # Not audited, like the schema guard: nothing was asked or refused, and the agent repeats the call with its explanation.
            return make_external_catalog_explanation_required(tool_name)
        if not approved:
            # A policy block, a timeout, or a missing approval channel is not the person saying no, and telling the agent it was makes it report a denial the person never made.
            refusal = take_refusal_reason()
            denial_reason = not_a_user_decision_message(refusal) if refusal else "User denied the request."
            guidance = take_denial_guidance()
            if guidance:
                denial_reason = f"{denial_reason} {guidance} Nothing was run. If you try again with that guidance, the call asks for approval again."
            envelope = make_external_catalog_permission_denied(tool_name, denial_reason)
            await record_external_catalog_audit(
                record=record, tool_name=tool_name, arguments=arguments,
                classification="denied", envelope=envelope,
                started_at=started_at, completed_at=utc_now_naive(),
            )
            return envelope

    token_outcome = await resolve_external_catalog_access_token(connection_id)
    if not token_outcome.access_token:
        envelope = make_external_catalog_auth_unavailable(token_outcome)
        await record_external_catalog_audit(
            record=record, tool_name=tool_name, arguments=arguments,
            classification="error", envelope=envelope,
            started_at=started_at, completed_at=utc_now_naive(),
        )
        return envelope
    client = get_external_catalog_mcp_client()
    envelope = await client.call_tool(record.server_url, tool_name, arguments, token_outcome.access_token)
    invalidate_cached_access_token_on_auth_error(connection_id, envelope)
    retry_envelope = await try_slack_refresh_and_retry(
        record=record,
        envelope=envelope,
        redo=lambda refreshed_token: client.call_tool(
            record.server_url,
            tool_name,
            arguments,
            refreshed_token,
        ),
    )
    if retry_envelope is None:
        retry_envelope = await try_generic_oauth_refresh_and_retry(
            record=record,
            envelope=envelope,
            redo=lambda refreshed_token: client.call_tool(
                record.server_url,
                tool_name,
                arguments,
                refreshed_token,
            ),
        )
    if retry_envelope is not None:
        envelope = retry_envelope
    record_connection_auth_rejection(connection_id, envelope)
    rate_retry_envelope = await try_rate_limit_wait_and_retry(
        record=record,
        envelope=envelope,
        redo=lambda: client.call_tool(record.server_url, tool_name, arguments, token_outcome.access_token),
        tool_name=tool_name,
    )
    if rate_retry_envelope is not None:
        envelope = rate_retry_envelope

    classification = "success" if envelope.get("ok") else "error"
    await record_external_catalog_audit(
        record=record, tool_name=tool_name, arguments=arguments,
        classification=classification, envelope=envelope,
        started_at=started_at, completed_at=utc_now_naive(),
    )
    return envelope
