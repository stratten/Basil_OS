"""Unified prompt, mid-turn update, and read-only verifier formatting for Task-Chain and Global Standing Rules."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

CHARS_PER_TOKEN = 3
RULES_BUDGET_SHARE = 0.04
RULES_MIN_CHARS = 800
RULES_MAX_CHARS = 8000
RULES_DEFAULT_CHARS = 6000
VERIFIER_MAX_CHARS = 3500
SHORT_ID_CHARS = 8

_PRECEDENCE_LINE = "Precedence: Current user turn > Task-Chain Rules > Global Standing Rules > Default system prompt."


def short_rule_id(rule_id: str) -> str:
    return str(rule_id)[:SHORT_ID_CHARS]


def _budget_chars(prompt_budget_tokens: Optional[int]) -> int:
    if not prompt_budget_tokens or prompt_budget_tokens <= 0:
        return RULES_DEFAULT_CHARS
    share = int(prompt_budget_tokens * CHARS_PER_TOKEN * RULES_BUDGET_SHARE)
    return max(RULES_MIN_CHARS, min(RULES_MAX_CHARS, share))


def _format_rule_line(rule: Dict[str, Any]) -> str:
    title = str(rule.get("title") or "").strip()
    body = str(rule.get("body") or "").strip()
    rid = short_rule_id(rule["id"])
    origin_note = " (auto-captured)" if rule.get("origin") == "agent_auto" else ""
    if title:
        return f"- [{rid}] {title}{origin_note}: {body}"
    return f"- [{rid}]{origin_note} {body}"


def build_standing_rules_prompt_section(
    chain_rules: List[Dict[str, Any]],
    global_rules: List[Dict[str, Any]],
    *,
    prompt_budget_tokens: Optional[int] = None,
) -> str:
    """Build one clearly delineated STANDING RULES block covering both Task-Chain and Global rules.

    On capable models, every active rule loads verbatim. When a small-window model cannot fit every rule, highest-priority rules load first (Task-Chain before Global) and the overflow line directs the agent to call task_rules(action="list").
    """
    if not chain_rules and not global_rules:
        return ""
    limit = _budget_chars(prompt_budget_tokens)
    header = f"STANDING RULES (loaded automatically for this turn). {_PRECEDENCE_LINE}"
    lines: List[str] = [header]
    used = len(header)
    omitted = 0

    def _append_group(heading: str, rules: List[Dict[str, Any]]) -> None:
        nonlocal used, omitted
        if not rules:
            return
        added_heading = False
        for rule in rules:
            formatted = _format_rule_line(rule)
            extra = len(formatted) + 1 + (len(heading) + 1 if not added_heading else 0)
            if used + extra > limit and (len(lines) > 1 or omitted > 0):
                omitted += 1
                continue
            if not added_heading:
                lines.append(heading)
                used += len(heading) + 1
                added_heading = True
            lines.append(formatted)
            used += len(formatted) + 1

    _append_group("Task-Chain Rules (applies to this task chain; higher precedence):", chain_rules)
    _append_group("Global Standing Rules (applies across all tasks):", global_rules)
    if omitted > 0:
        lines.append(f"- +{omitted} more active rule{'s' if omitted != 1 else ''} — call task_rules(action=\"list\") to inspect them.")
    return "\n".join(lines)


def build_mid_turn_rules_update_message(
    chain_rules: List[Dict[str, Any]],
    global_rules: List[Dict[str, Any]],
    *,
    prompt_budget_tokens: Optional[int] = None,
) -> str:
    """Message injected mid-run when standing rules change while a turn is executing."""
    section = build_standing_rules_prompt_section(
        chain_rules, global_rules, prompt_budget_tokens=prompt_budget_tokens
    )
    if not section:
        return (
            "[STANDING RULES UPDATED]\n"
            "All previously active standing rules for this turn have been paused, undone, or removed. "
            "Continue following the user's current request without those rules."
        )
    return (
        "[STANDING RULES UPDATED]\n"
        "The user updated standing rules during this run. Follow this updated set immediately for all remaining steps:\n"
        f"{section}"
    )


def build_standing_rules_verifier_evidence(
    chain_rules: List[Dict[str, Any]],
    global_rules: List[Dict[str, Any]],
) -> str:
    """Read-only evidence block for the post-turn outcome verifier."""
    if not chain_rules and not global_rules:
        return ""
    header = (
        "ACTIVE STANDING RULES (read-only context for your reasoning; "
        "do NOT change outcome, request a retry, or write continuation_instructions because of these rules alone; "
        "note any clear rule conflict in your reasoning). "
        f"{_PRECEDENCE_LINE}"
    )
    lines: List[str] = [header]
    used = len(header)
    omitted = 0

    def _add(heading: str, rules: List[Dict[str, Any]]) -> None:
        nonlocal used, omitted
        if not rules:
            return
        wrote_heading = False
        for rule in rules:
            formatted = _format_rule_line(rule)
            extra = len(formatted) + 1 + (len(heading) + 1 if not wrote_heading else 0)
            if used + extra > VERIFIER_MAX_CHARS:
                omitted += 1
                continue
            if not wrote_heading:
                lines.append(heading)
                used += len(heading) + 1
                wrote_heading = True
            lines.append(formatted)
            used += len(formatted) + 1

    _add("Task-Chain Rules:", chain_rules)
    _add("Global Standing Rules:", global_rules)
    if omitted > 0:
        lines.append(f"- and {omitted} more active rule{'s' if omitted != 1 else ''}")
    return "\n".join(lines)
