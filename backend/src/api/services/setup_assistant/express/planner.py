"""Builds the express plan: what each comfort level would do on this particular Mac."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Dict, List, Optional

from api.core.models.model_download.disk_space import (
    disk_shortfall_message,
    download_disk_required_gb,
    parse_registry_size_gb,
)
from api.core.runtime.live_memory import LiveMemory, read_live_memory
from api.core.runtime.machine_name import a_machine_this_size, this_machine, this_machines_possessive

from .catalog import (
    CATALOG,
    DOWNLOAD_THINKING,
    DOWNLOAD_VOICE_FAST,
    DOWNLOAD_VOICE_QUALITY,
    ENTRY_BY_ID,
    already_matches,
    caution_for,
    includes,
    summary_for,
)
from .device import can_reach_download_host, read_device_summary
from .models import ComfortLevel, DeviceSummary, ExistingCloudRoute, ExpressItem, ExpressPlan, PreflightCheck

# The starter pack numbers its models by download priority: 1 and 2 are the two transcription models, 3 is the reasoning model.
_STARTER_ID_BY_PRIORITY: Dict[int, str] = {1: DOWNLOAD_VOICE_FAST, 2: DOWNLOAD_VOICE_QUALITY, 3: DOWNLOAD_THINKING}

# Disk is allocated in this order, so a tight disk never gives the thinking model's room to a voice model.
_DISK_ORDER = (DOWNLOAD_THINKING, DOWNLOAD_VOICE_FAST, DOWNLOAD_VOICE_QUALITY)

_DESCRIPTION_SIZE = re.compile(r"\((\d+(?:\.\d+)?)\s*(MB|GB)\)", re.IGNORECASE)

NETWORK_MESSAGE = "I couldn't reach the download server. Check your internet connection and check again."

LOCAL_NOTE = "Everything here stays on this Mac while I think with the local model. If you later switch to a cloud model, the text I read goes to that provider."
LOW_MEMORY_NOTE = "This Mac has less memory than most, so I picked a smaller thinking model. It works, but answers will be slower than on a larger Mac."
NO_THINKING_NOTE = "I can't set up the thinking model right now. You can finish that step yourself on the next screen."

# Memory the local thinking model needs beyond its file size, for the model's working space and the apps the person keeps open.
_LIVE_MEMORY_HEADROOM_GB = 2.0

_PROVIDER_LABELS = {"anthropic": "Anthropic", "openai": "OpenAI", "google": "Google"}


def _no_existing_cloud_route(_preferences: Any) -> Optional[ExistingCloudRoute]:
    return None


def _no_memory_use_note() -> Optional[str]:
    return None


def read_memory_use_note() -> Optional[str]:
    """The sentence that says why a smaller thinking model is offered because other apps are holding much of this Mac's memory, or None when they are not."""
    from api.core.models.models_registry import get_model
    from api.core.models.preference_models.defaults import _choose_setup_local_reasoning_model
    from api.core.runtime.memory_pressure import memory_use_note

    choice = _choose_setup_local_reasoning_model()
    if not choice.limited_by_memory_use:
        return None

    def name_of(model_id: str) -> str:
        return str((get_model(model_id) or {}).get("display_name") or model_id)

    return memory_use_note(choice.memory_pressure, name_of(choice.model_id), name_of(choice.memory_use_limited_from_model_id))


def _no_live_memory() -> Optional[LiveMemory]:
    return None


def read_existing_cloud_route(preferences: Any) -> Optional[ExistingCloudRoute]:
    """The cloud route that already runs the assistant, or None when it uses local models only.

    A fresh install defaults to local only, so this is None until the person chose Basil Cloud (and is signed in) or their own keys (and saved one).
    """
    from api.core.models.preferences import APIKeyPreference
    from config.api_keys import has_user_key

    auth = preferences.auth
    preference = auth.api_key_preference
    if preference in (APIKeyPreference.BASIL_CLOUD, APIKeyPreference.APP_KEYS, APIKeyPreference.TRIAL):
        return ExistingCloudRoute(mode="basil_cloud", label="Basil Cloud") if auth.is_authenticated else None
    if preference == APIKeyPreference.OWN_KEYS:
        for provider, label in _PROVIDER_LABELS.items():
            if has_user_key(provider):
                return ExistingCloudRoute(mode="provider_key", provider=provider, label=f"your {label} key")
    return None


def cloud_route_note(route: ExistingCloudRoute) -> str:
    return (
        f"I'll keep thinking with {route.label}, so what you give me goes to that provider as it does today. "
        "The local thinking model is optional here, and downloading it does not switch me to it."
    )


def cloud_advisory_for(device: DeviceSummary, live: Optional[LiveMemory], thinking_size_gb: Optional[float]) -> Optional[str]:
    """Advice that an API model suits this machine better, from its memory size and how much is free right now. None when a local model fits comfortably."""
    if thinking_size_gb is not None and live is not None and live.available_gb < thinking_size_gb + _LIVE_MEMORY_HEADROOM_GB:
        return (
            f"Only {live.available_gb:.1f} GB of memory is free right now, and the local thinking model needs about "
            f"{thinking_size_gb + _LIVE_MEMORY_HEADROOM_GB:.0f} GB, so it may be slow or fail to load while your other apps are open. "
            f"A cloud model runs better under these conditions because it does not use {this_machines_possessive()} memory."
        )
    if device.memory_tier == "low":
        return (
            f"{this_machine().capitalize()} has {device.total_ram_gb} GB of memory. A cloud model usually runs better on {a_machine_this_size()} "
            "because it does not use your memory, and you can still add a local model later."
        )
    return None


@dataclass
class ExpressEnvironment:
    """Everything the planner reads from the outside, so tests can supply fakes."""

    read_device: Callable[[], DeviceSummary]
    starter_models: Callable[[], List[Dict[str, Any]]]
    is_installed: Callable[[str, str], bool]
    model_info: Callable[[str], Optional[Dict[str, Any]]]
    can_reach_download_host: Callable[[], Awaitable[bool]]
    load_preferences: Callable[[], Any]
    existing_cloud_route: Callable[[Any], Optional[ExistingCloudRoute]] = field(default=_no_existing_cloud_route)
    read_live_memory: Callable[[], Optional[LiveMemory]] = field(default=_no_live_memory)
    memory_use_note: Callable[[], Optional[str]] = field(default=_no_memory_use_note)


def default_environment(model_service: Any) -> ExpressEnvironment:
    from api.core.models.models_registry import get_model
    from api.core.preferences.preferences_io import load_preferences
    from api.routes.onboarding import get_starter_models

    return ExpressEnvironment(
        read_device=read_device_summary,
        starter_models=lambda: get_starter_models(model_service),
        is_installed=model_service.is_model_downloaded,
        model_info=get_model,
        can_reach_download_host=can_reach_download_host,
        load_preferences=load_preferences,
        existing_cloud_route=read_existing_cloud_route,
        read_live_memory=read_live_memory,
        memory_use_note=read_memory_use_note,
    )


@dataclass
class DownloadSpec:
    model_type: str
    variant: str
    model_id: str
    display_name: Optional[str]
    size_gb: Optional[float]
    installed: bool


def _size_from_description(description: str) -> Optional[float]:
    match = _DESCRIPTION_SIZE.search(description)
    if match is None:
        return None
    value = float(match.group(1))
    return value / 1024 if match.group(2).upper() == "MB" else value


class ExpressPlanner:
    def __init__(self, environment: ExpressEnvironment) -> None:
        self._environment = environment

    def download_specs(self) -> Dict[str, DownloadSpec]:
        """The three starter downloads keyed by catalog id, read once from the starter pack for this Mac."""
        env = self._environment
        specs: Dict[str, DownloadSpec] = {}
        for starter in env.starter_models():
            entry_id = _STARTER_ID_BY_PRIORITY.get(int(starter.get("priority", 0)))
            if entry_id is None:
                continue
            model_type = str(starter["model_type"])
            variant = str(starter["variant"])
            model_id = f"{model_type}-{variant}"
            info = env.model_info(model_id) or {}
            size_gb = parse_registry_size_gb(info.get("size"))
            if size_gb is None:
                size_gb = _size_from_description(str(starter.get("description", "")))
            specs[entry_id] = DownloadSpec(
                model_type=model_type,
                variant=variant,
                model_id=model_id,
                display_name=str(info.get("display_name") or "") or None,
                size_gb=size_gb,
                installed=bool(env.is_installed(model_type, variant)),
            )
        return specs

    def existing_cloud_route(self) -> Optional[ExistingCloudRoute]:
        """The cloud route that already runs the assistant, read from the saved preferences, or None."""
        env = self._environment
        return env.existing_cloud_route(env.load_preferences())

    async def build_plan(self, comfort: ComfortLevel) -> ExpressPlan:
        env = self._environment
        device = env.read_device()
        preferences = env.load_preferences()
        specs = self.download_specs()
        cloud_route = env.existing_cloud_route(preferences)

        unavailable: Dict[str, str] = {}
        remaining_gb = device.free_disk_gb
        for entry_id in _DISK_ORDER:
            spec = specs.get(entry_id)
            if spec is None or spec.installed or spec.size_gb is None:
                continue
            required_gb = download_disk_required_gb(f"{spec.size_gb}GB")
            if remaining_gb is None or required_gb is None:
                continue
            if remaining_gb < required_gb:
                unavailable[entry_id] = disk_shortfall_message(
                    spec.display_name or ENTRY_BY_ID[entry_id].title, required_gb, remaining_gb
                )
            else:
                remaining_gb -= spec.size_gb

        needs_download = any(not spec.installed for spec in specs.values())
        if not needs_download:
            disk_check = PreflightCheck(id="disk", ok=True, message="Nothing needs downloading.")
        elif unavailable:
            disk_check = PreflightCheck(id="disk", ok=False, message="This Mac does not have enough free space for every download.")
        elif device.free_disk_gb is None:
            disk_check = PreflightCheck(
                id="disk", ok=True, message="I couldn't read the free disk space, so each download checks for room as it starts."
            )
        else:
            disk_check = PreflightCheck(id="disk", ok=True, message="There is room for the downloads.")

        pending = [entry_id for entry_id in _DISK_ORDER if entry_id in specs and not specs[entry_id].installed and entry_id not in unavailable]
        if not pending:
            network_check = PreflightCheck(id="network", ok=True, message="No downloads are waiting, so no internet connection is needed.")
        elif await env.can_reach_download_host():
            network_check = PreflightCheck(id="network", ok=True, message="The download server is reachable.")
        else:
            for entry_id in pending:
                unavailable[entry_id] = NETWORK_MESSAGE
            network_check = PreflightCheck(id="network", ok=False, message=NETWORK_MESSAGE)

        items: List[ExpressItem] = []
        for entry in CATALOG:
            if not includes(comfort, entry):
                continue
            extra: Dict[str, Any] = {}
            if entry.group == "downloads":
                spec = specs.get(entry.id)
                if spec is None:
                    continue
                already = spec.installed
                reason = None if already else unavailable.get(entry.id)
                extra = {"model_id": spec.model_id, "model_name": spec.display_name, "download_size_gb": spec.size_gb}
            else:
                already = already_matches(entry.id, comfort, preferences)
                reason = None
            items.append(
                ExpressItem(
                    id=entry.id,
                    group=entry.group,
                    title=entry.title,
                    summary=summary_for(entry.id, comfort),
                    caution=caution_for(entry.id),
                    comfort=entry.comfort,
                    permissions=list(entry.permissions),
                    native=entry.native,
                    already_done=already,
                    unavailable_reason=reason,
                    selected=reason is None and not already,
                    default_ticked=entry.ticked_by_default and not self._offers_thinking_model_unticked(entry.id, comfort, cloud_route),
                    **extra,
                )
            )

        thinking = next((item for item in items if item.id == DOWNLOAD_THINKING), None)
        thinking_available = thinking is not None and (thinking.already_done or thinking.selected)

        notes = [cloud_route_note(cloud_route) if cloud_route else LOCAL_NOTE]
        if device.memory_tier == "low":
            notes.append(LOW_MEMORY_NOTE)
        memory_note = env.memory_use_note()
        if memory_note:
            notes.append(memory_note)
        if not thinking_available:
            notes.append(NO_THINKING_NOTE)

        thinking_spec = specs.get(DOWNLOAD_THINKING)
        advisory = cloud_advisory_for(device, env.read_live_memory(), thinking_spec.size_gb if thinking_spec else None)

        return ExpressPlan(
            comfort=comfort,
            device=device,
            preflight=[disk_check, network_check],
            items=items,
            notes=notes,
            thinking_model_available=thinking_available,
            existing_cloud_route=cloud_route,
            cloud_advisory=advisory,
        )

    @staticmethod
    def _offers_thinking_model_unticked(entry_id: str, comfort: ComfortLevel, cloud_route: Optional[ExistingCloudRoute]) -> bool:
        """With a cloud route already running the assistant, the local thinking model is an optional extra: unticked unless this is the all-in setup, which downloads everything this Mac can run."""
        return entry_id == DOWNLOAD_THINKING and cloud_route is not None and comfort != "all_in"

