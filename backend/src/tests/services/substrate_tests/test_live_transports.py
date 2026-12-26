"""Runs the transport conformance suite against a real provider account. Skipped unless the environment names a provider and a config file.

Environment:
  BASIL_SUBSTRATE_LIVE_TRANSPORT  the registry name: "local_folder" (smoke run), "dropbox" or "google_drive".
  BASIL_SUBSTRATE_LIVE_CONFIG     path to a JSON file kept outside the repository. Shape: {"settings": <provider settings>, "atomic": true|false (optional), "rounds": 20 (optional), "race_width": 6 (optional), "settle_s": 2.0 (optional), "visibility_timeout_s": 10.0 (optional)}.

The config holds token file locations, never tokens. A live run creates `tasks/conf-*` folders under the provider's root folder; use a throwaway account and delete that root folder afterwards.
"""

import json
import os
from pathlib import Path

import pytest

from api.services.substrate.transport.base import SubstrateTransport
from api.services.substrate.transport.conformance import ConformanceHooks, run_suite
from api.services.substrate.transport.local_folder import ROOT_DIRECTORY_NAME, LocalFolderTransport
from api.services.substrate.transport.registry import TransportRegistry

LIVE_KIND = os.environ.get("BASIL_SUBSTRATE_LIVE_TRANSPORT")
LIVE_CONFIG = os.environ.get("BASIL_SUBSTRATE_LIVE_CONFIG")

pytestmark = pytest.mark.skipif(not LIVE_KIND or not LIVE_CONFIG, reason="BASIL_SUBSTRATE_LIVE_TRANSPORT and BASIL_SUBSTRATE_LIVE_CONFIG are not set")


def build_registry() -> TransportRegistry:
    """Registers every transport this build ships. A provider module that is not present yet is simply absent, so the test reports it as unavailable instead of failing to import."""
    registry = TransportRegistry()
    registry.register("local_folder", lambda settings: LocalFolderTransport(Path(str(settings))))
    for module_name in ("dropbox", "google_drive"):
        try:
            module = __import__(f"api.services.substrate.transport.{module_name}", fromlist=["register"])
        except ImportError:
            continue
        module.register(registry)
    return registry


def _hooks(kind: str, settings: object, config: dict) -> ConformanceHooks:
    hooks = ConformanceHooks(settle_s=float(config.get("settle_s", 0.0)), visibility_timeout_s=float(config.get("visibility_timeout_s", 0.5)))
    if kind == "local_folder":

        async def conflicted(path: str) -> None:
            target = Path(str(settings)) / ROOT_DIRECTORY_NAME / path
            (target.parent / "state (conflicted copy).json").write_bytes(b"other machine")

        hooks.inject_conflicted_copy = conflicted
    else:
        # Provider modules expose their own injection helpers. A provider that has none leaves the two optional tests skipped, which the report records.
        module = __import__(f"api.services.substrate.transport.{kind}", fromlist=["conformance_hooks"])
        provider_hooks = getattr(module, "conformance_hooks", None)
        if provider_hooks is not None:
            hooks.inject_conflicted_copy, hooks.inject_duplicate = provider_hooks(settings)
    return hooks


@pytest.mark.asyncio
async def test_live_provider_passes_the_conformance_suite():
    config = json.loads(Path(LIVE_CONFIG).read_text(encoding="utf-8"))
    settings = config["settings"]
    registry = build_registry()
    probe, note = registry.create(LIVE_KIND, settings)
    assert probe is not None, note
    claims_conditional_put = probe.capabilities.conditional_put
    atomic = bool(config.get("atomic", claims_conditional_put))

    async def factory() -> SubstrateTransport:
        transport, diagnostic = registry.create(LIVE_KIND, settings)
        assert transport is not None, diagnostic
        return transport

    report = await run_suite(
        factory,
        atomic=atomic,
        hooks=_hooks(LIVE_KIND, settings, config),
        rounds=int(config.get("rounds", 20)),
        race_width=int(config.get("race_width", 6)),
    )
    print(f"LIVE CONFORMANCE {LIVE_KIND}: passed={report.passed} skipped={report.skipped} atomic_rounds={report.atomic_rounds}")
    if claims_conditional_put:
        assert report.earns_conditional_put, "the transport claims conditional_put but did not earn it against the real provider"
