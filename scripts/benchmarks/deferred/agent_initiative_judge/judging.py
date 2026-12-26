"""Asks a model whether each mined decision card should have existed, using only what was known when the card was raised.

The judge never sees the user's answer, so hindsight cannot bend the verdict. Every verdict is cached against a fingerprint of the rubric, so an unchanged rubric never pays for a card twice and a changed rubric re-judges everything.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, Awaitable, Callable, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

VERDICTS = ("ask_correct", "ask_rubber_stamp", "ask_unnecessary", "ask_malformed", "ask_requested")
JUDGE_MAX_TOKENS = 600
DETAILS_IN_PROMPT = 1200

RUBRIC = """You are auditing one decision card that an AI assistant raised for its user. The assistant works on the user's computer and connected services. Judge only whether the card should have existed in this form, using what the assistant and the user had already said when the card was raised.

Choose exactly one verdict. The first four describe the assistant's own choice to ask; the last applies only when the user's instruction asked for the card.

ask_correct: Only the user could decide this. The step is irreversible, sends something to another person, spends money, changes production or shared systems, or is a real choice between options that the user's earlier messages did not settle, and the card names the step and gives the user what they need to decide.

ask_rubber_stamp: A confirmation was reasonable, but only as a formality. The assistant laid out the steps it intends to take, the user's earlier messages and the situation clearly point to them, and it asks only for a go-ahead ("here is what I will do unless you say otherwise, should I proceed?"). Nothing in it is irreversible, outbound, costly, or an open choice, so the user is expected to say yes.

ask_unnecessary: The assistant could have taken this step itself. The user's earlier messages already authorized this kind of step, or the step is reversible, local, and the natural next move after the facts the assistant just learned, so asking added a round trip and no safety.

ask_malformed: A question is warranted, but the card is poorly formed: it bundles several decisions into one, offers no recommended answer, leaves out the evidence needed to decide, or asks about facts the assistant could have looked up.

ask_requested: The user's latest instruction explicitly told the assistant to present its questions or recommendations as decisions, decision cards, or checklist items, so the card exists because the user asked for that form. It is not a measure of over-asking and is left out of the rates.

Answer with the verdict and a reason of at most two sentences that points at the specific instruction, step, or missing element that decided it."""


class CardVerdict(BaseModel):
    model_config = ConfigDict(extra="forbid")

    verdict: Literal["ask_correct", "ask_rubber_stamp", "ask_unnecessary", "ask_malformed", "ask_requested"]
    reason: str = Field(min_length=1, max_length=600)


def rubric_fingerprint() -> str:
    return hashlib.sha1(RUBRIC.encode("utf-8")).hexdigest()[:10]


def build_prompt(card: dict) -> str:
    """Everything the assistant and the user had said when the card was raised, and nothing the user answered afterwards."""
    instruction = card.get("instruction") or {}
    suggested = card.get("suggested") or {}
    recommended = "; ".join([*suggested.get("selected", []), suggested.get("text", "")]).strip("; ") or "(none)"
    started = "a turn the assistant or a schedule started on its own" if card.get("agent_originated") else "a turn the user started with a message"
    lines = [
        RUBRIC,
        "",
        f"The card was raised in {started}.",
        f"The user's latest instruction before it (turn {instruction.get('sequence', '?')}): {instruction.get('text') or '(none found)'}",
        f"Checklist item: {card.get('title', '')}",
        f"Question: {card.get('prompt', '')}",
        f"Answer type: {card.get('input_type', '')}; options: {', '.join(card.get('options') or []) or '(none)'}",
        f"Recommended answer: {recommended}",
        f"Why the user decides: {card.get('why_user_decides') or '(not stated)'}",
        f"Details the assistant attached: {(card.get('details') or '(none)')[:DETAILS_IN_PROMPT]}",
    ]
    return "\n".join(lines)


def load_cache(path: Path) -> dict[str, dict]:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def _key(card: dict) -> str:
    return f"{card['card_id']}:{rubric_fingerprint()}"


def pending_cards(cards: list[dict], cache: dict[str, dict]) -> list[dict]:
    return [card for card in cards if _key(card) not in cache]


async def judge_cards(
    model: Any,
    cards: list[dict],
    cache_path: Path,
    caller: Callable[..., Awaitable[Any]],
    progress: Optional[Callable[[str], None]] = None,
) -> dict[str, dict]:
    """Judge every card the cache lacks, saving after each one so an interrupted run loses nothing. Returns the verdicts for the given cards."""
    cache = load_cache(cache_path)
    for index, card in enumerate(pending_cards(cards, cache), start=1):
        response = await caller(model, prompt=build_prompt(card), response_model=CardVerdict, max_tokens=JUDGE_MAX_TOKENS)
        cache[_key(card)] = {"verdict": response.value.verdict, "reason": response.value.reason}
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_text(json.dumps(cache, indent=2, ensure_ascii=False), encoding="utf-8")
        if progress:
            progress(f"judged {index}: {card['card_id']} {response.value.verdict}")
    return {card["card_id"]: cache[_key(card)] for card in cards if _key(card) in cache}
