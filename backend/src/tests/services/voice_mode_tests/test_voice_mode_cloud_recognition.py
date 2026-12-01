import numpy as np
import pytest

from api.services.transcription.backends.openai_whisper_api import service as service_module
from api.services.transcription.backends.openai_whisper_api.service import OpenAIWhisperAPITranscriptionService
from api.services.voice_mode.asr_adapter import SpeechRecognizer


class RecordingCloud:
    def __init__(self):
        self.calls = []

    async def transcribe_without_history(self, audio_data, language=None):
        self.calls.append((len(audio_data), language))
        return "turn the lights off"


def _one_second():
    return np.zeros(16000, dtype=np.float32)


@pytest.mark.asyncio
async def test_a_selected_cloud_model_is_used_for_turns_that_something_local_already_admitted():
    cloud = RecordingCloud()
    recognizer = SpeechRecognizer(local_resolver=lambda: None, configured_resolver=lambda: cloud)
    assert await recognizer.transcribe(_one_second()) == "turn the lights off"
    assert cloud.calls == [(16000 * 4, "en")]


@pytest.mark.asyncio
async def test_a_local_only_request_never_reaches_the_selected_cloud_model():
    cloud = RecordingCloud()
    recognizer = SpeechRecognizer(local_resolver=lambda: None, configured_resolver=lambda: cloud)
    with pytest.raises(RuntimeError):
        await recognizer.transcribe(_one_second(), local_only=True)
    assert cloud.calls == []


@pytest.mark.asyncio
async def test_warm_up_never_spends_a_cloud_request_but_does_warm_a_local_model():
    cloud = RecordingCloud()
    await SpeechRecognizer(local_resolver=lambda: None, configured_resolver=lambda: cloud).warm_up()
    assert cloud.calls == []

    class Parakeet:
        runs = 0

        def transcribe_array(self, audio):
            Parakeet.runs += 1
            return []

    local = Parakeet()
    await SpeechRecognizer(local_resolver=lambda: local, configured_resolver=lambda: local).warm_up()
    assert Parakeet.runs == 1


def _cloud_service(monkeypatch, *, through_auth_proxy):
    service = OpenAIWhisperAPITranscriptionService()
    service._api_model_name = "whisper-1"
    service._model_loaded = True
    sent = []

    async def direct(wav_bytes, suffix, language=None):
        sent.append(("direct", wav_bytes[:4], suffix, language))
        return " hello there "

    async def proxy(wav_bytes, suffix, language=None):
        sent.append(("proxy", wav_bytes[:4], suffix, language))
        return " hello there "

    async def forbidden(*args, **kwargs):
        raise AssertionError("the Transcription history must not be touched")

    monkeypatch.setattr(service, "_transcribe_direct", direct)
    monkeypatch.setattr(service, "_transcribe_via_auth_proxy", proxy)
    monkeypatch.setattr(service_module, "should_route_through_auth_service", lambda: through_auth_proxy)
    for name in ("begin", "complete", "fail"):
        monkeypatch.setattr(service_module.transcription_lifecycle, name, forbidden)
    return service, sent


@pytest.mark.asyncio
@pytest.mark.parametrize("through_auth_proxy,route", [(False, "direct"), (True, "proxy")])
async def test_transcribe_without_history_sends_the_clip_and_leaves_no_history_row(monkeypatch, through_auth_proxy, route):
    service, sent = _cloud_service(monkeypatch, through_auth_proxy=through_auth_proxy)
    text = await service.transcribe_without_history(_one_second().tobytes(), language="en")
    assert text == "hello there"
    assert sent == [(route, b"RIFF", ".wav", "en")]


@pytest.mark.asyncio
async def test_transcribe_without_history_loads_the_model_on_first_use(monkeypatch):
    service, _sent = _cloud_service(monkeypatch, through_auth_proxy=False)
    service._model_loaded = False
    monkeypatch.setattr(service, "load_model", lambda: setattr(service, "_model_loaded", True))
    await service.transcribe_without_history(_one_second().tobytes())
    assert service._model_loaded is True
