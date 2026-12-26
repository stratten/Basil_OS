"""The display form of a checklist item id.

Every item id the model is shown starts with `ITEM_ID_PREFIX`, so any surface that renders the model's text can tell an item id from other hexadecimal text, even after the item has been deleted. The database keeps full UUIDs. The web constant `CHECKLIST_ITEM_ID_PREFIX` in `checklistStore.ts` must match.
"""

from __future__ import annotations

ITEM_ID_PREFIX = "item-"


def strip_item_id_prefix(reference: str) -> str:
    """The id without the display prefix, so `item-3debdfcb`, `3debdfcb`, and the full UUID all name the same item."""
    text = str(reference or "").strip()
    return text[len(ITEM_ID_PREFIX):] if text.lower().startswith(ITEM_ID_PREFIX) else text
