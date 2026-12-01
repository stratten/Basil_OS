import json
import sys
from contextlib import contextmanager
from types import SimpleNamespace

import numpy as np
import pytest

from api.services.voice_mode import asr_adapter, paths
from api.services.voice_mode.asr_adapter import SpeechRecognizer, resolve_local_transcription_service
from api.services.voice_mode.enrollment import ENROLLMENT_PROMPTS, EnrollmentCollector
from api.services.voice_mode.speaker_gate import EMBEDDING_DIMENSION, SpeakerGate, decide
from api.services.voice_mode.speech_segmenter import SpeechSegmenter
from api.services.voice_mode.utterance_text import (
    OWN_SPEECH_WINDOW_SECONDS,
    SpokenTextMemory,
    contains_wake_phrase,
    strip_wake_phrase,
)
from api.services.voice_mode.wake_listener import WAKE_DEBOUNCE_SECONDS, WAKE_FRAME_SAMPLES, WakeListener
from api.services.wake_word.capture_endpointing import FRAME_SAMPLES, FRAME_SECONDS


class ScriptedProbability:
    def __init__(self, script):
        self._script = list(script)
        self.resets = 0

    def __call__(self, frame):
        return self._script.pop(0) if self._script else 0.0

    def reset(self):
        self.resets += 1


def _frames(count):
    return np.zeros(count * FRAME_SAMPLES, dtype=np.int16)


def _segmenter(script, **overrides):
    options = dict(end_silence_seconds=25 * FRAME_SECONDS, min_speech_seconds=8 * FRAME_SECONDS, pre_roll_seconds=12 * FRAME_SECONDS)
    options.update(overrides)
    return SpeechSegmenter(ScriptedProbability(script), **options)


def test_segmenter_emits_one_segment_with_pre_roll_and_trailing_silence():
    script = [0.0] * 20 + [0.9] * 20 + [0.0] * 40
    segmenter = _segmenter(script)
    segments = segmenter.feed(_frames(80))
    assert len(segments) == 1
    segment = segments[0]
    assert segment.speech_seconds == pytest.approx(20 * FRAME_SECONDS)
    assert segment.start_seconds == pytest.approx(8 * FRAME_SECONDS)
    assert segment.audio.size == (12 + 20 + 25) * FRAME_SAMPLES
    assert segment.end_seconds - segment.start_seconds == pytest.approx(57 * FRAME_SECONDS)
    assert segmenter.in_speech is False


def test_segmenter_discards_bursts_shorter_than_the_minimum():
    segmenter = _segmenter([0.9] * 4 + [0.0] * 40)
    assert segmenter.feed(_frames(44)) == []
    assert segmenter.in_speech is False


def test_segmenter_cuts_continuous_speech_at_the_maximum_length():
    segmenter = _segmenter([0.9] * 100, max_segment_seconds=31 * FRAME_SECONDS)
    segments = segmenter.feed(_frames(100))
    assert len(segments) == 3
    assert all(item.audio.size == 31 * FRAME_SAMPLES for item in segments)


def test_segmenter_carries_partial_frames_between_feeds_and_ignores_empty_input():
    probability = ScriptedProbability([0.9] * 20)
    segmenter = SpeechSegmenter(probability, min_speech_seconds=8 * FRAME_SECONDS)
    assert segmenter.feed(np.zeros(0, dtype=np.int16)) == []
    segmenter.feed(np.zeros(300, dtype=np.int16))
    assert segmenter.audio_clock_seconds == 0
    segmenter.feed(np.zeros(300, dtype=np.int16))
    assert segmenter.audio_clock_seconds == pytest.approx(FRAME_SECONDS)


def test_segmenter_reports_open_speech_and_resets():
    probability = ScriptedProbability([0.9] * 10)
    segmenter = SpeechSegmenter(probability)
    segmenter.feed(_frames(10))
    assert segmenter.in_speech is True
    assert segmenter.active_speech_seconds == pytest.approx(10 * FRAME_SECONDS)
    segmenter.reset()
    assert segmenter.in_speech is False and segmenter.active_speech_seconds == 0.0
    assert probability.resets >= 1


class FakeDetector:
    def __init__(self, callback, fire_on_frame=None, available=True, explode=False):
        self.callback = callback
        self.oww_model = object() if available else None
        self.frames = []
        self.fire_on_frame = fire_on_frame
        self.explode = explode
        self.reset_calls = 0

    def process_audio_frame(self, frame):
        if self.explode:
            raise RuntimeError("model failed")
        self.frames.append(len(frame))
        if self.fire_on_frame is not None and len(self.frames) == self.fire_on_frame:
            self.callback("hey_basil")

    def reset_detection_state(self):
        self.reset_calls += 1


def _listener(clock, **detector_options):
    holder = {}

    def factory(callback):
        holder["detector"] = FakeDetector(callback, **detector_options)
        return holder["detector"]

    return WakeListener(detector_factory=factory, clock=clock), holder


def test_wake_listener_reports_a_detection_once_and_debounces():
    now = [100.0]
    listener, holder = _listener(lambda: now[0], fire_on_frame=2)
    assert listener.feed(np.zeros(WAKE_FRAME_SAMPLES * 3 // 2, dtype=np.int16)) is False
    assert listener.feed(np.zeros(WAKE_FRAME_SAMPLES, dtype=np.int16)) is True
    assert holder["detector"].frames == [WAKE_FRAME_SAMPLES, WAKE_FRAME_SAMPLES]
    assert listener.feed(np.zeros(WAKE_FRAME_SAMPLES, dtype=np.int16)) is False
    holder["detector"].callback("hey_basil")
    assert listener.feed(np.zeros(WAKE_FRAME_SAMPLES, dtype=np.int16)) is False
    now[0] += WAKE_DEBOUNCE_SECONDS + 0.1
    holder["detector"].callback("hey_basil")
    assert listener.feed(np.zeros(WAKE_FRAME_SAMPLES, dtype=np.int16)) is True


def test_wake_listener_is_inert_without_a_model_and_survives_a_failing_frame():
    listener, holder = _listener(lambda: 0.0, available=False)
    assert listener.available is False
    assert listener.feed(np.zeros(WAKE_FRAME_SAMPLES, dtype=np.int16)) is False
    assert holder["detector"].frames == []
    failing, _ = _listener(lambda: 0.0, explode=True)
    assert failing.feed(np.zeros(WAKE_FRAME_SAMPLES * 2, dtype=np.int16)) is False


def test_wake_listener_reset_clears_the_detector_state():
    listener, holder = _listener(lambda: 0.0)
    listener.reset()
    assert holder["detector"].reset_calls == 1


@pytest.mark.parametrize(
    "heard, expected",
    [
        ("Hey Basil, what's the weather today?", "what's the weather today?"),
        ("basil remind me where we were", "remind me where we were"),
        ("Okay Bazel what time is it", "what time is it"),
        ("hey there basil", "hey there basil"),
        ("What's the basic plan", "What's the basic plan"),
        ("", ""),
        (None, ""),
    ],
)
def test_strip_wake_phrase(heard, expected):
    assert strip_wake_phrase(heard) == expected


def test_contains_wake_phrase():
    assert contains_wake_phrase("Hey Basil, hello")
    assert contains_wake_phrase("basil")
    assert not contains_wake_phrase("tell basil later")
    assert not contains_wake_phrase("")


def test_spoken_text_memory_recognizes_basils_own_speech_and_expires():
    now = [0.0]
    memory = SpokenTextMemory(clock=lambda: now[0])
    memory.remember("Your build finished and I have two suggestions for what to do next")
    assert memory.matches("your build finished and I have two suggestions") is True
    assert memory.matches("what is the weather like in London today") is False
    assert memory.matches("build finished") is False
    now[0] += OWN_SPEECH_WINDOW_SECONDS + 1
    assert memory.matches("your build finished and I have two suggestions") is False


def test_spoken_text_memory_with_nothing_remembered_never_matches():
    memory = SpokenTextMemory()
    assert memory.matches("anything at all that is long enough") is False
    memory.remember("")
    assert memory.matches("anything at all that is long enough") is False


@pytest.mark.parametrize(
    "score, expected",
    [(None, "no_profile"), (0.9, "accept"), (0.5, "accept"), (0.4, "uncertain"), (0.35, "uncertain"), (0.34, "reject"), (-0.2, "reject")],
)
def test_decide(score, expected):
    assert decide(score, accept=0.5, reject=0.35) == expected


def _unit(seed):
    vector = np.random.default_rng(seed).normal(size=EMBEDDING_DIMENSION).astype(np.float32)
    return vector / np.linalg.norm(vector)


def test_speaker_profile_round_trip_and_scoring(voice_roots, monkeypatch):
    gate = SpeakerGate()
    assert gate.is_enrolled() is False
    assert gate.score(np.zeros(16000 * 2, dtype=np.float32)) is None
    first, second = _unit(1), _unit(2)
    gate.save_profile([first, second], seconds=21.456)
    payload = json.loads(paths.speaker_profile_path().read_text(encoding="utf-8"))
    assert payload["segments"] == 2 and payload["seconds"] == 21.46
    assert len(payload["embedding"]) == EMBEDDING_DIMENSION
    assert np.linalg.norm(payload["embedding"]) == pytest.approx(1.0, abs=1e-4)
    assert gate.is_enrolled() is True
    monkeypatch.setattr(gate, "embed", lambda audio: first)
    reloaded = SpeakerGate()
    monkeypatch.setattr(reloaded, "embed", lambda audio: first)
    expected = float(np.dot((first + second) / np.linalg.norm(first + second), first))
    assert gate.score(np.zeros(16000 * 2, dtype=np.float32)) == pytest.approx(expected, abs=1e-4)
    assert reloaded.score(np.zeros(16000 * 2, dtype=np.float32)) == pytest.approx(expected, abs=1e-4)
    monkeypatch.setattr(gate, "embed", lambda audio: None)
    assert gate.score(np.zeros(100, dtype=np.float32)) is None
    gate.delete_profile()
    gate.delete_profile()
    assert gate.is_enrolled() is False and gate.score(np.zeros(16000 * 2, dtype=np.float32)) is None


def test_speaker_gate_rejects_empty_profiles_and_bad_profile_files(voice_roots):
    gate = SpeakerGate()
    with pytest.raises(ValueError):
        gate.save_profile([], seconds=1.0)
    paths.voice_data_dir(create=True)
    paths.speaker_profile_path().write_text(json.dumps({"embedding": [0.1, 0.2]}), encoding="utf-8")
    assert SpeakerGate().score(np.zeros(16000 * 2, dtype=np.float32)) is None
    paths.speaker_profile_path().write_text("{broken", encoding="utf-8")
    assert SpeakerGate().score(np.zeros(16000 * 2, dtype=np.float32)) is None


def test_speaker_gate_embed_refuses_short_audio_without_loading_the_model(voice_roots):
    gate = SpeakerGate()
    assert gate.embed(np.zeros(100, dtype=np.float32)) is None
    assert gate._session is None


def test_enrollment_collector_completes_only_with_enough_speech_and_segments():
    collector = EnrollmentCollector()
    assert collector.add(None, 5.0) is False
    assert collector.add(_unit(1), 1.0) is False
    assert collector.prompt == ENROLLMENT_PROMPTS[0]
    assert collector.add(_unit(2), 12.0) is True
    assert collector.complete is False
    assert collector.prompt == ENROLLMENT_PROMPTS[1]
    for seed in (3, 4, 5):
        collector.add(_unit(seed), 3.0)
    assert collector.segments == 4 and collector.seconds == pytest.approx(21.0)
    assert collector.complete is True
    copy = collector.embeddings()
    copy.clear()
    assert collector.segments == 4


def test_enrollment_needs_the_minimum_number_of_segments_even_with_long_speech():
    collector = EnrollmentCollector()
    collector.add(_unit(1), 25.0)
    assert collector.seconds >= collector.target_seconds and collector.complete is False


class _Service:
    pass


class OpenAIWhisperAPITranscriptionService:
    pass


def _patch_resolver(monkeypatch, service, shared=None, resolver_error=False):
    import api.dependencies as dependencies

    def resolve():
        if resolver_error:
            raise RuntimeError("boom")
        return service

    monkeypatch.setattr(dependencies, "resolve_transcription_service", resolve)
    fake_main = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(wake_word_service=SimpleNamespace(transcription_service=shared))))
    monkeypatch.setitem(sys.modules, "api.main", fake_main)


def test_resolver_returns_a_local_service_and_refuses_cloud(monkeypatch):
    local = _Service()
    _patch_resolver(monkeypatch, local)
    assert resolve_local_transcription_service() is local
    _patch_resolver(monkeypatch, OpenAIWhisperAPITranscriptionService())
    assert resolve_local_transcription_service() is None
    shared = _Service()
    _patch_resolver(monkeypatch, OpenAIWhisperAPITranscriptionService(), shared=shared)
    assert resolve_local_transcription_service() is shared
    _patch_resolver(monkeypatch, None, resolver_error=True)
    assert resolve_local_transcription_service() is None


def test_recognizer_availability_reports_the_reason_when_nothing_is_usable():
    local_only = SpeechRecognizer(local_resolver=lambda: None, configured_resolver=lambda: _Service())
    assert local_only.availability(local_only=True)[0] is False
    available, reason = local_only.availability()
    assert available is True and reason is None
    unavailable, message = local_only.availability(local_only=True)
    assert "local" in message.lower() and "ambient" in message.lower()
    nothing = SpeechRecognizer(local_resolver=lambda: None, configured_resolver=lambda: None)
    unavailable, message = nothing.availability()
    assert unavailable is False and "local" not in message.lower()


@pytest.mark.asyncio
async def test_recognizer_transcribes_with_the_parakeet_style_service():
    class Parakeet:
        def transcribe_array(self, audio):
            return [("hello", 0.0, 0.5), (" world ", 0.5, 1.0), ("", 1.0, 1.1)]

    recognizer = SpeechRecognizer(local_resolver=lambda: Parakeet(), configured_resolver=lambda: Parakeet())
    assert await recognizer.transcribe(np.zeros(16000, dtype=np.float32)) == "hello world"


@pytest.mark.asyncio
async def test_recognizer_transcribes_with_the_whisper_style_service():
    class Manager:
        @contextmanager
        def acquire_warm_pipeline(self, priority):
            assert priority == "live"
            yield lambda audio, return_timestamps: {"chunks": [{"text": " turn the lights"}, {"text": " off"}]}

    class Whisper:
        model_manager = Manager()

        def __init__(self):
            self.loaded = False

        def is_model_loaded(self):
            return self.loaded

        def load_model(self):
            self.loaded = True

    service = Whisper()
    recognizer = SpeechRecognizer(local_resolver=lambda: service, configured_resolver=lambda: service)
    assert await recognizer.transcribe(np.zeros(16000, dtype=np.float32)) == "turn the lights off"
    assert service.loaded is True


@pytest.mark.asyncio
async def test_recognizer_raises_when_no_service_or_no_in_memory_path_exists():
    with pytest.raises(RuntimeError):
        await SpeechRecognizer(local_resolver=lambda: None, configured_resolver=lambda: None).transcribe(np.zeros(16000, dtype=np.float32))
    with pytest.raises(RuntimeError):
        await SpeechRecognizer(local_resolver=lambda: _Service(), configured_resolver=lambda: _Service()).transcribe(np.zeros(16000, dtype=np.float32))
