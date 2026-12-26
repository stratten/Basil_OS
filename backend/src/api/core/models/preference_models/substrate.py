"""Substrate (phone control) preference models."""

from typing import Dict

from pydantic import BaseModel, Field, field_validator

SUBSTRATE_TRANSPORTS = ("none", "local_folder", "dropbox", "google_drive", "onedrive")
SUBSTRATE_APPROVAL_POLICIES = ("all", "low_medium_only", "none")


class SubstrateSnapshotSettings(BaseModel):
    """Portable snapshot schedule (P14). Reserved now so the preference group never needs a second migration."""

    enabled: bool = False
    min_interval_hours: int = Field(default=24, ge=1, le=24 * 30)
    idle_minutes: int = Field(default=10, ge=1, le=240)
    require_ac_power: bool = True


class SubstrateSettings(BaseModel):
    """Settings for the shared substrate. The feature is off by default, and enabled=False is the global kill switch.

    Text values are stored as plain strings and normalized, never as enums, because an unreadable preferences file is replaced by defaults
    and a newer build may have saved a value this build does not know. An unknown approval policy falls back to "none", the safest value.
    """

    enabled: bool = False
    transport: str = "none"
    local_folder_path: str = ""
    default_approval_policy: str = "all"
    trust_folder_access: bool = False
    encrypt_documents: bool = False
    oauth_client_id_overrides: Dict[str, str] = Field(default_factory=dict)
    snapshots: SubstrateSnapshotSettings = Field(default_factory=SubstrateSnapshotSettings)

    @field_validator("transport", mode="before")
    @classmethod
    def _normalize_transport(cls, value: object) -> str:
        text = str(value).strip().lower() if value is not None else "none"
        return text if text else "none"

    @field_validator("default_approval_policy", mode="before")
    @classmethod
    def _normalize_policy(cls, value: object) -> str:
        if value is None:
            return "all"
        text = str(value).strip().lower()
        return text if text in SUBSTRATE_APPROVAL_POLICIES else "none"

    @property
    def transport_is_known(self) -> bool:
        return self.transport in SUBSTRATE_TRANSPORTS
