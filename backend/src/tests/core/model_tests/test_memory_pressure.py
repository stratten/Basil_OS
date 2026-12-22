"""The quick memory-pressure reading that lowers the model setup recommends when other apps are holding much of this Mac's memory."""

import pytest

from api.core.models.models_registry import get_local_reasoning_models
from api.core.models.preference_models import defaults
from api.core.models.preference_models.defaults import (
    _choose_local_reasoning_model,
    _choose_setup_local_reasoning_model,
    _get_default_local_reasoning_model_id,
    _get_setup_local_reasoning_model_id,
)
from api.core.runtime import memory_pressure, mlx_support
from api.core.runtime.live_memory import LiveMemory
from api.core.runtime.local_model_memory_preflight import refusal_message, smaller_model_suggestion
from api.core.runtime.memory_pressure import (
    MINIMUM_EXCESS_GB,
    assess_memory_pressure,
    clear_memory_pressure_cache,
    measure_memory_pressure,
    memory_use_note,
)
from api.routes.onboarding import get_starter_models

MLX_9B = "Qwen-qwen35-9b-mlx-4bit"
MLX_4B = "Qwen-qwen35-4b-mlx-4bit"


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    """Pressure measuring is switched off for the suite, so these tests switch it on and start from a clean cache."""
    monkeypatch.delenv(memory_pressure.PRESSURE_DISABLED_ENVIRONMENT_KEY, raising=False)
    monkeypatch.setattr(mlx_support, "mlx_runtime_available", lambda: True)
    monkeypatch.setattr(defaults, "_detected_free_disk_gb", lambda: 500.0)
    monkeypatch.setattr(memory_pressure, "_basil_held_gb", lambda: 0.0)
    clear_memory_pressure_cache()
    yield
    clear_memory_pressure_cache()


def _reading(total_gb: float, available_gb: float) -> LiveMemory:
    return LiveMemory(total_gb=total_gb, available_gb=available_gb, used_percent=100.0 * (total_gb - available_gb) / total_gb)


def _measure(total_gb: float, available_gb: float, basil_held_gb: float = 0.0):
    readings = [_reading(total_gb, available_gb)] * 4
    return assess_memory_pressure(readings, basil_held_gb)


def test_a_mostly_idle_mac_has_no_excess_use():
    pressure = _measure(24, 18)

    assert pressure.other_use_gb == pytest.approx(6.0)
    assert pressure.excess_use_gb == 0
    assert not pressure.is_limiting
    assert pressure.effective_ram_gb == 24


@pytest.mark.parametrize("held_gb", [12, 13.5, 15])
def test_twelve_to_fifteen_gb_held_by_other_apps_on_a_24_gb_mac_is_a_limit(held_gb):
    pressure = _measure(24, 24 - held_gb)

    assert pressure.is_limiting
    assert pressure.excess_use_gb >= MINIMUM_EXCESS_GB
    assert pressure.effective_ram_gb < 24


def test_memory_held_by_models_basil_loaded_itself_is_not_counted_against_the_machine():
    pressure = _measure(24, 6, basil_held_gb=10)

    assert pressure.other_use_gb == pytest.approx(8.0)
    assert not pressure.is_limiting


def test_one_busy_instant_does_not_move_the_median():
    readings = [_reading(24, 18), _reading(24, 18), _reading(24, 2), _reading(24, 18)]

    pressure = assess_memory_pressure(readings)

    assert pressure.typical_available_gb == 18
    assert not pressure.is_limiting


def test_no_readings_gives_no_pressure():
    assert assess_memory_pressure([]) is None


def test_a_burst_that_cannot_read_memory_gives_none_and_does_not_raise():
    assert measure_memory_pressure(read_memory=lambda: None, sleep=lambda _seconds: None) is None


def test_a_burst_takes_several_readings_and_waits_between_them():
    pauses = []
    count = []

    def read():
        count.append(1)
        return _reading(24, 10)

    pressure = measure_memory_pressure(read_memory=read, sleep=pauses.append)

    assert pressure.sample_count == memory_pressure.BURST_SAMPLE_COUNT == len(count)
    assert len(pauses) == memory_pressure.BURST_SAMPLE_COUNT - 1


def test_the_switch_turns_measuring_off(monkeypatch):
    monkeypatch.setenv(memory_pressure.PRESSURE_DISABLED_ENVIRONMENT_KEY, "off")

    assert measure_memory_pressure(read_memory=lambda: _reading(24, 2), sleep=lambda _seconds: None) is None


def test_the_production_measurement_is_cached_so_the_recommendation_does_not_flip_mid_download(monkeypatch):
    reads = []

    def read():
        reads.append(1)
        return _reading(24, 9)

    monkeypatch.setattr(memory_pressure, "read_live_memory", read)
    monkeypatch.setattr(memory_pressure.time, "sleep", lambda _seconds: None)
    clock = {"now": 1000.0}

    first = measure_memory_pressure(sleep=lambda _seconds: None, now=lambda: clock["now"])
    after_first = len(reads)
    second = measure_memory_pressure(sleep=lambda _seconds: None, now=lambda: clock["now"] + 60)
    clock["now"] += memory_pressure.CACHE_SECONDS + 1
    measure_memory_pressure(sleep=lambda _seconds: None, now=lambda: clock["now"])

    assert second is first
    assert after_first == memory_pressure.BURST_SAMPLE_COUNT
    assert len(reads) == 2 * memory_pressure.BURST_SAMPLE_COUNT


def test_the_note_only_speaks_when_pressure_changed_the_choice(monkeypatch):
    monkeypatch.setattr("sys.platform", "darwin")
    assert memory_use_note(None, "Small", "Large") is None
    assert memory_use_note(_measure(24, 18), "Small", "Large") is None
    note = memory_use_note(_measure(24, 9), "Small", "Large")
    assert "15 GB of this Mac's 24 GB" in note
    assert "Small instead of Large" in note


def test_messages_name_the_machine_as_a_computer_off_macos(monkeypatch):
    monkeypatch.setattr("sys.platform", "linux")
    note = memory_use_note(_measure(24, 9), "Small", "Large")
    assert "15 GB of this computer's 24 GB" in note
    assert "Mac" not in note
    refusal = refusal_message(model_name="Big model", weights_gb=6.0, available_gb=0.5, consumers=[])
    assert "and this computer has 0.5 GB free right now" in refusal
    assert "Mac" not in refusal

    monkeypatch.setattr("sys.platform", "darwin")
    assert "and this Mac has 0.5 GB free right now" in refusal_message(model_name="Big model", weights_gb=6.0, available_gb=0.5, consumers=[])


def test_a_24_gb_mac_that_is_mostly_idle_is_offered_the_nine_b_model():
    choice = _choose_local_reasoning_model(total_ram_gb=24, memory_pressure=_measure(24, 18))

    assert choice.model_id == MLX_9B
    assert not choice.limited_by_memory_use


def test_a_24_gb_mac_whose_other_apps_hold_fifteen_gb_is_offered_the_four_b_model_and_the_reason_is_kept():
    pressure = _measure(24, 9)

    choice = _choose_local_reasoning_model(total_ram_gb=24, memory_pressure=pressure)

    assert choice.model_id == MLX_4B
    assert choice.limited_by_memory_use
    assert choice.memory_use_limited_from_model_id == MLX_9B
    assert choice.memory_pressure is pressure


def test_pressure_never_raises_the_choice_above_what_total_memory_allows():
    choice = _choose_local_reasoning_model(total_ram_gb=16, memory_pressure=_measure(16, 15))

    assert choice.model_id == MLX_4B
    assert not choice.limited_by_memory_use


def test_the_stored_default_ignores_how_busy_the_mac_is(monkeypatch):
    monkeypatch.setattr(memory_pressure, "read_live_memory", lambda: _reading(24, 4))
    monkeypatch.setattr(defaults, "_detected_total_ram_gb", lambda: 24)

    assert _get_default_local_reasoning_model_id() == MLX_9B


def test_setup_follows_the_live_pressure_end_to_end(monkeypatch):
    monkeypatch.setattr(defaults, "_detected_total_ram_gb", lambda: 24)
    monkeypatch.setattr(memory_pressure, "read_live_memory", lambda: _reading(24, 9))

    assert _get_setup_local_reasoning_model_id() == MLX_4B
    starter = next(entry for entry in get_starter_models(_Service()) if entry["model_type"] == "Qwen")
    assert starter["variant"] == "qwen35-4b-mlx-4bit"
    assert _choose_setup_local_reasoning_model().limited_by_memory_use


def test_setup_keeps_the_nine_b_model_when_the_mac_is_mostly_idle(monkeypatch):
    monkeypatch.setattr(defaults, "_detected_total_ram_gb", lambda: 24)
    monkeypatch.setattr(memory_pressure, "read_live_memory", lambda: _reading(24, 18))

    assert _get_setup_local_reasoning_model_id() == MLX_9B


class _Service:
    def is_model_downloaded(self, model_type, variant):
        return False


def test_a_refused_load_names_a_smaller_model_that_would_load_right_now():
    models = get_local_reasoning_models()
    nine_b_gb = float(models[MLX_9B]["size"].removesuffix("GB"))

    suggestion = smaller_model_suggestion(nine_b_gb, available_gb=4.5)

    assert suggestion is not None
    name, size_gb = suggestion
    assert size_gb < nine_b_gb
    assert size_gb + 1.0 <= 4.5
    message = refusal_message(model_name="Big model", weights_gb=nine_b_gb, available_gb=4.5, consumers=[])
    assert f"{name} (about {size_gb:.1f} GB) would load right now." in message


def test_no_suggestion_is_made_when_nothing_smaller_would_fit():
    assert smaller_model_suggestion(6.0, available_gb=0.5) is None
    message = refusal_message(model_name="Big model", weights_gb=6.0, available_gb=0.5, consumers=[])
    assert "would load right now" not in message
    assert "choose a smaller model or an API model" in message
