from __future__ import annotations

import subprocess

import pytest

from api.core.runtime.hardware_capability_service import HardwareCapabilityService


@pytest.fixture(autouse=True)
def fresh_shared_profile():
    HardwareCapabilityService.reset_process_profile_for_tests()
    yield
    HardwareCapabilityService.reset_process_profile_for_tests()


def _count_detections(monkeypatch) -> list[int]:
    calls = [0]
    original = HardwareCapabilityService._detect_profile

    def counting(self):
        calls[0] += 1
        return original(self)

    monkeypatch.setattr(HardwareCapabilityService, "_detect_profile", counting)
    return calls


def test_default_instances_detect_the_hardware_once_between_them(monkeypatch):
    calls = _count_detections(monkeypatch)

    first = HardwareCapabilityService().get_profile()
    second = HardwareCapabilityService().get_profile()
    third = HardwareCapabilityService()

    assert calls[0] == 1
    assert second is first
    assert third.get_profile() is first
    assert calls[0] == 1


def test_refresh_detects_again_and_every_default_instance_sees_the_new_profile(monkeypatch):
    calls = _count_detections(monkeypatch)
    older = HardwareCapabilityService()
    older.get_profile()

    refreshed = HardwareCapabilityService().get_profile(refresh=True)

    assert calls[0] == 2
    assert HardwareCapabilityService().get_profile() is refreshed


def test_an_instance_with_its_own_probes_never_uses_or_changes_the_shared_profile(monkeypatch):
    shared = HardwareCapabilityService().get_profile()
    calls = _count_detections(monkeypatch)

    def stub_run(*args, **kwargs):
        return subprocess.CompletedProcess(args, 0, stdout="Stub Chip\n", stderr="")

    own = HardwareCapabilityService(subprocess_run=stub_run)
    own_profile = own.get_profile()

    assert calls[0] == 1
    assert own_profile is not shared
    assert HardwareCapabilityService().get_profile() is shared
    assert calls[0] == 1


def test_a_failed_detection_does_not_leave_a_shared_profile_behind(monkeypatch):
    def failing(self):
        raise RuntimeError("probe failed")

    monkeypatch.setattr(HardwareCapabilityService, "_detect_profile", failing)
    with pytest.raises(RuntimeError):
        HardwareCapabilityService().get_profile()
    monkeypatch.undo()

    assert HardwareCapabilityService().get_profile() is not None
