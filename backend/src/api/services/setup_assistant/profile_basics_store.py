"""Saves the two profile facts the guided setup questions collect: what to call the person, and their role."""

from __future__ import annotations

from typing import Optional

MAX_PREFERRED_NAME_LENGTH = 80
MAX_JOB_TITLE_LENGTH = 120


def _clean(value: Optional[str], limit: int, label: str) -> Optional[str]:
    """Collapse whitespace; None or blank means "not provided". Raises ValueError when longer than the limit."""
    if value is None:
        return None
    cleaned = " ".join(value.split())
    if not cleaned:
        return None
    if len(cleaned) > limit:
        raise ValueError(f"The {label} is too long (limit {limit} characters).")
    return cleaned


async def save_profile_basics(*, preferred_name: Optional[str], job_title: Optional[str]) -> bool:
    """Set the profile's preferred name and job title, keeping every other profile field.

    A field that is None or blank is left as it was, so a skipped question never erases what the person already saved. Returns False, saving nothing, when neither field was provided. Raises ValueError when a provided field is too long.
    """
    name = _clean(preferred_name, MAX_PREFERRED_NAME_LENGTH, "name")
    title = _clean(job_title, MAX_JOB_TITLE_LENGTH, "role")
    if name is None and title is None:
        return False

    # Imported here so the personalization service is resolved when saving, not when this module loads.
    from api.core.knowledge.personalization_models import UserProfileCreate
    from api.core.knowledge.personalization_service import PersonalizationService

    personalization = PersonalizationService()
    existing = await personalization.get_user_profile()
    await personalization.create_or_update_user_profile(
        UserProfileCreate(
            full_name=existing.full_name if existing else None,
            preferred_name=name if name is not None else (existing.preferred_name if existing else None),
            email=existing.email if existing else None,
            job_title=title if title is not None else (existing.job_title if existing else None),
            company_name=existing.company_name if existing else None,
            industry=existing.industry if existing else None,
            default_formality=existing.default_formality if existing else None,
            default_tone=existing.default_tone if existing else None,
            custom_instructions=existing.custom_instructions if existing else None,
        )
    )
    return True
