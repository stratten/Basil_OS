import inspect
from types import SimpleNamespace

from api.services.wake_word.wake_word_service import WakeWordService


def _service(*, listening, capturing_task=False, enabled=True):
    service = WakeWordService.__new__(WakeWordService)
    service._is_actively_listening = listening
    service._is_capturing_agent_task = capturing_task
    service._is_globally_enabled_by_user = enabled
    service._voice_mode_hold = False
    service._voice_mode_resume_listening = False
    return service


def test_constructor_initializes_the_hold_flags():
    source = inspect.getsource(WakeWordService.__init__)
    assert "self._voice_mode_hold = False" in source
    assert "self._voice_mode_resume_listening = False" in source


def test_hold_stops_an_idle_wake_word_capture_and_release_restarts_it(monkeypatch):
    service = _service(listening=True)
    calls = []

    def stop_listening():
        calls.append("stop")
        service._is_actively_listening = False

    monkeypatch.setattr(service, "stop_listening", stop_listening)
    monkeypatch.setattr(service, "start_listening", lambda: calls.append("start"))
    service.hold_for_voice_mode()
    assert calls == ["stop"] and service._voice_mode_hold is True and service._voice_mode_resume_listening is True
    service.release_voice_mode_hold()
    assert calls == ["stop", "start"] and service._voice_mode_hold is False and service._voice_mode_resume_listening is False


def test_hold_leaves_an_in_progress_agent_task_capture_alone(monkeypatch):
    service = _service(listening=True, capturing_task=True)
    calls = []
    monkeypatch.setattr(service, "stop_listening", lambda: calls.append("stop"))
    service.hold_for_voice_mode()
    assert calls == [] and service._voice_mode_hold is True


def test_release_does_not_restart_when_capture_was_not_running_or_is_disabled(monkeypatch):
    for listening, enabled in ((False, True), (True, False)):
        service = _service(listening=listening, enabled=enabled)
        calls = []
        monkeypatch.setattr(service, "stop_listening", lambda: setattr(service, "_is_actively_listening", False))
        monkeypatch.setattr(service, "start_listening", lambda: calls.append("start"))
        service.hold_for_voice_mode()
        service.release_voice_mode_hold()
        assert calls == []


def test_start_listening_is_refused_while_the_hold_is_active():
    started = []
    service = _service(listening=False)
    service.audio_capturer = SimpleNamespace(start=lambda: started.append("capture"))
    service.wake_word_detector = SimpleNamespace(oww_model=object())
    service._voice_mode_hold = True
    service.start_listening()
    assert started == [] and service._is_actively_listening is False


def test_repeated_hold_and_release_are_harmless(monkeypatch):
    service = _service(listening=False)
    monkeypatch.setattr(service, "start_listening", lambda: (_ for _ in ()).throw(AssertionError("must not start")))
    service.hold_for_voice_mode()
    service.hold_for_voice_mode()
    service.release_voice_mode_hold()
    service.release_voice_mode_hold()
    assert service._voice_mode_hold is False
