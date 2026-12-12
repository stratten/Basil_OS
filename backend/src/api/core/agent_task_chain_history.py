"""The shape of the earlier turns that a follow-up task carries into its run.

A follow-up used to store a copy of every earlier turn, with each turn's full result, in its own ``accumulated_artifacts``. The copies repeat data that is already in the earlier turns' own rows, and a chain's storage grew with the square of its length: a 264 turn chain held 3.9 GB for about 25 MB of distinct results. The copy is no longer stored. It is built from the chain's rows when it is needed, in the shape the stored copy had.

This module has no dependencies beyond the standard library, so the maintenance script that removes the old copies can use the same definition of the shape as the code that builds the history at run time.
"""

from __future__ import annotations

from typing import Any, Dict, Iterable, List

CHAIN_HISTORY_KEY = "chain_agentTasks"


def chain_agent_task_artifact(record: Any) -> Dict[str, Any]:
    """One earlier turn, in the shape the planner and the context assembler read."""
    artifact: Dict[str, Any] = {
        "id": record.id,
        "root_task_id": record.root_task_id or record.id,
        "previous_task_id": record.previous_task_id,
        "sequence": record.chain_sequence_number,
        "text": record.transcribed_prompt,
        "timestamp": record.timestamp.isoformat(),
        "status": record.status,
    }
    if record.result_data:
        artifact["result"] = record.result_data
    if record.operation_parameters:
        artifact["operation"] = record.operation_parameters
    return artifact


def chain_agent_task_artifacts(records: Iterable[Any]) -> List[Dict[str, Any]]:
    return [chain_agent_task_artifact(record) for record in records]


def turns_before(records: Iterable[Any], task: Any) -> List[Any]:
    """The turns of the chain that came before ``task``, which is what its stored copy held when it was submitted.

    A turn comes before ``task`` when its sequence number is lower. When ``task`` has no sequence number, every other turn of the chain counts.
    """
    own_sequence = getattr(task, "chain_sequence_number", None)
    earlier: List[Any] = []
    for record in records:
        if record.id == task.id:
            continue
        if own_sequence and (record.chain_sequence_number or 0) >= own_sequence:
            continue
        earlier.append(record)
    return earlier
