"""Combining several suggested-action proposals into one, and splitting them apart again.

A combined proposal is an ordinary entry in an analysis file's ``suggested_actions`` list, so promoting it to a To-Do, starting it, dismissing it, and persisting its outcome all use the existing code. The only differences are its ``combined_from_ids`` and the ``combined_into_id`` that each original carries while it is combined, which lets every counter and bulk action skip the originals.

Kept HTTP-agnostic, like ``analysis_proposal_store``, so it can be unit-tested without FastAPI.
"""

import hashlib
import json
from typing import Any, Dict, List, Optional, Sequence

from api.services.meetings.meeting_recorder import MeetingRecorder

from .analysis_summary import ANALYSIS_FILENAME_RE

MIN_COMBINED_PROPOSALS = 2
MAX_COMBINED_PROPOSALS = 12
MAX_COMBINED_TITLE_CHARS = 200
COMBINED_CAPABILITY_TYPE = "combined"


class ProposalConflict(Exception):
    """The proposals are in a state that cannot be combined or split, for example one already has a To-Do."""


def _collapse(text: Any) -> str:
    return " ".join(str(text or "").split())


def _is_untouched(proposal: Dict[str, Any]) -> bool:
    """True when nothing has been done with the proposal yet, so it can still be folded into another."""
    return (
        (proposal.get("execution_status") or "proposed") == "proposed"
        and not proposal.get("todo_id")
        and not proposal.get("submitted_agent_task_id")
    )


def combined_proposal_id(constituent_ids: Sequence[str]) -> str:
    digest = hashlib.sha1("|".join(sorted(constituent_ids)).encode("utf-8")).hexdigest()
    return f"combined-{digest[:16]}"


def default_combined_title(constituents: Sequence[Dict[str, Any]]) -> str:
    """The shared label the analysis model gave them, else the first title and a count of the rest."""
    labels = {_collapse(item.get("related_group_label")) for item in constituents}
    labels.discard("")
    if len(labels) == 1 and all(_collapse(item.get("related_group_label")) for item in constituents):
        return labels.pop()
    first = _collapse(constituents[0].get("source_task"))
    return f"{first} and {len(constituents) - 1} more"


def _indented(text: str) -> str:
    return "\n".join(f"   {line}" if line.strip() else "" for line in text.strip().splitlines())


def compose_combined_draft(constituents: Sequence[Dict[str, Any]], drafts: Sequence[str]) -> str:
    """One ordered list: each original's title, with its draft indented beneath it."""
    lines = [
        f"Handle these {len(constituents)} related follow-ups together as one piece of work, and report the outcome of each item separately.",
        "",
    ]
    for number, (item, draft) in enumerate(zip(constituents, drafts), start=1):
        lines.append(f"{number}. {_collapse(item.get('source_task'))}")
        body = _indented(draft)
        if body:
            lines.append(body)
    return "\n".join(lines)


def build_combined_proposal(
    constituents: Sequence[Dict[str, Any]],
    drafts: Sequence[str],
    title: Optional[str],
) -> Dict[str, Any]:
    """The combined proposal for already-ordered constituents and their current drafts."""
    clean_title = _collapse(title)[:MAX_COMBINED_TITLE_CHARS].strip() or default_combined_title(constituents)[:MAX_COMBINED_TITLE_CHARS].strip()
    contexts = [str(item.get("source_context")).strip() for item in constituents if str(item.get("source_context") or "").strip()]
    timestamps = [item["source_timestamp"] for item in constituents if isinstance(item.get("source_timestamp"), (int, float))]
    speakers = {item.get("source_speaker") for item in constituents}
    missing: List[str] = []
    for item in constituents:
        for entry in item.get("missing_information") or []:
            if entry not in missing:
                missing.append(entry)
    indexes: List[int] = []
    for item in constituents:
        for index in item.get("source_action_item_indexes") or []:
            if index not in indexes:
                indexes.append(index)
    ids = [item["id"] for item in constituents]
    return {
        "id": combined_proposal_id(ids),
        "source_action_item_indexes": indexes,
        "source_action_item_index": indexes[0] if indexes else None,
        "source_task": clean_title,
        "source_context": "\n\n".join(contexts) if contexts else None,
        "source_timestamp": min(timestamps) if timestamps else None,
        "source_speaker": next(iter(speakers)) if len(speakers) == 1 else None,
        "suggested_agent_task": compose_combined_draft(constituents, drafts),
        "capability_type": COMBINED_CAPABILITY_TYPE,
        "confidence": min(float(item.get("confidence") or 0.0) for item in constituents),
        "why_basil_can_help": f"Combines {len(constituents)} related follow-ups so you track and start them as one.",
        "missing_information": missing,
        "requires_user_confirmation": True,
        "disposition": "todo_candidate",
        "execution_mode": "agent_assisted" if any(item.get("execution_mode", "agent_assisted") == "agent_assisted" for item in constituents) else "todo_only",
        "workspace_source": "meeting_analysis",
        "execution_status": "proposed",
        "submitted_agent_task_id": None,
        "todo_id": None,
        "related_group_label": None,
        "combined_from_ids": ids,
        "combined_into_id": None,
    }


def _read_analysis(meeting_id: str, filename: str):
    if not ANALYSIS_FILENAME_RE.match(filename):
        raise ValueError(f"Invalid analysis filename: {filename}")
    path = MeetingRecorder.get_meeting_directory(meeting_id) / filename
    if not path.exists():
        raise FileNotFoundError(f"Analysis {filename} not found for meeting {meeting_id}")
    with open(path, "r") as handle:
        return path, json.load(handle)


def _write_analysis(path, data: Dict[str, Any]) -> None:
    with open(path, "w") as handle:
        json.dump(data, handle, indent=2, default=str)


def combine_proposals(
    meeting_id: str,
    filename: str,
    items: Sequence[Dict[str, Any]],
    title: Optional[str] = None,
) -> Dict[str, Any]:
    """Fold two or more untouched proposals into one new proposal and return it.

    ``items`` are ``{"proposal_id": str, "suggested_agent_task": Optional[str]}``; the draft text, when given, is the user's current edit and replaces the stored draft.

    Raises:
        ValueError: too few or too many proposals, or a duplicate id.
        FileNotFoundError / KeyError: the analysis file or a proposal is missing.
        ProposalConflict: a proposal is not combinable.
    """
    ids = [str(item.get("proposal_id") or "") for item in items]
    if len(ids) < MIN_COMBINED_PROPOSALS:
        raise ValueError("Choose at least two suggested actions to combine.")
    if len(ids) > MAX_COMBINED_PROPOSALS:
        raise ValueError(f"At most {MAX_COMBINED_PROPOSALS} suggested actions can be combined at once.")
    if len(set(ids)) != len(ids) or "" in ids:
        raise ValueError("Each suggested action can be chosen only once.")
    path, data = _read_analysis(meeting_id, filename)
    proposals: List[Dict[str, Any]] = data.get("suggested_actions") or []
    by_id = {proposal.get("id"): proposal for proposal in proposals}
    for proposal_id in ids:
        if proposal_id not in by_id:
            raise KeyError(f"Proposal {proposal_id} not found in {filename}")
    for proposal_id in ids:
        proposal = by_id[proposal_id]
        if proposal.get("combined_into_id") or proposal.get("combined_from_ids"):
            raise ProposalConflict("A suggested action that is already combined cannot be combined again. Split it first.")
        if not _is_untouched(proposal):
            raise ProposalConflict("Only suggested actions that have not been added to To-Dos, started, or dismissed can be combined.")
    new_id = combined_proposal_id(ids)
    if new_id in by_id:
        raise ProposalConflict("These suggested actions are already combined.")

    requested = {str(item.get("proposal_id")): item for item in items}
    ordered = sorted(
        ids,
        key=lambda proposal_id: (
            not isinstance(by_id[proposal_id].get("source_timestamp"), (int, float)),
            by_id[proposal_id].get("source_timestamp") or 0,
            ids.index(proposal_id),
        ),
    )
    constituents = [by_id[proposal_id] for proposal_id in ordered]
    drafts = [
        str(requested[proposal_id].get("suggested_agent_task") or "").strip() or str(by_id[proposal_id].get("suggested_agent_task") or "")
        for proposal_id in ordered
    ]
    combined = build_combined_proposal(constituents, drafts, title)
    first_position = min(proposals.index(by_id[proposal_id]) for proposal_id in ids)
    for proposal in constituents:
        proposal["combined_into_id"] = new_id
    proposals.insert(first_position, combined)
    data["suggested_actions"] = proposals
    _write_analysis(path, data)
    return combined


def split_proposal(meeting_id: str, filename: str, combined_id: str) -> Dict[str, Any]:
    """Remove a combined proposal and bring its originals back as separate cards.

    Raises:
        FileNotFoundError / KeyError: the analysis file or the proposal is missing.
        ProposalConflict: it is not a combination, or a To-Do or agent task already exists for it.
    """
    path, data = _read_analysis(meeting_id, filename)
    proposals: List[Dict[str, Any]] = data.get("suggested_actions") or []
    combined = next((proposal for proposal in proposals if proposal.get("id") == combined_id), None)
    if combined is None:
        raise KeyError(f"Proposal {combined_id} not found in {filename}")
    if not combined.get("combined_from_ids"):
        raise ProposalConflict("This suggested action is not a combination.")
    if combined.get("todo_id") or combined.get("submitted_agent_task_id"):
        raise ProposalConflict("A combination that already has a To-Do or a running task cannot be split.")
    restored: List[str] = []
    for proposal in proposals:
        if proposal.get("combined_into_id") == combined_id:
            proposal["combined_into_id"] = None
            restored.append(str(proposal.get("id")))
    data["suggested_actions"] = [proposal for proposal in proposals if proposal.get("id") != combined_id]
    _write_analysis(path, data)
    return {"combined_id": combined_id, "restored_ids": restored}
