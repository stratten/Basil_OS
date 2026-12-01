import numpy as np
import pytest

from api.services.voice_mode import kokoro_engine, phonemizer
from api.services.voice_mode.speech_text import (
    MAX_SENTENCE_CHARACTERS,
    MIN_SENTENCE_CHARACTERS,
    normalize_for_speech,
    split_sentences,
)
from api.services.voice_mode.text_to_speech import TextToSpeech


def test_markdown_formatting_is_removed():
    text = normalize_for_speech("# Title\n\n**Bold** and *italic* with `code` and a [link](https://example.com/page).")
    assert "#" not in text and "*" not in text and "`" not in text and "https://" not in text
    assert "Bold and italic with code and a link." in text


def test_code_blocks_and_tables_are_replaced_by_notes():
    text = normalize_for_speech("Here is the fix.\n\n```python\nprint('x')\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n")
    assert "print" not in text and "|" not in text
    assert "The code is on screen." in text and "A table is on screen." in text


def test_bare_urls_and_file_paths_are_made_speakable():
    text = normalize_for_speech("Open https://example.com/a/b and edit /Users/me/project/main.py now")
    assert "a link" in text and "the file main.py" in text
    assert "/Users" not in text


def test_bullets_become_sentences_and_emoji_is_dropped():
    text = normalize_for_speech("- first option\n- second option 🎉\n1. third option")
    assert text.splitlines() == ["first option.", "second option.", "third option."]


def test_empty_and_none_inputs_are_safe():
    assert normalize_for_speech("") == ""
    assert normalize_for_speech(None) == ""
    assert split_sentences("") == []


def test_sentences_are_split_and_short_fragments_merged():
    sentences = split_sentences("It worked. Yes! Now the second part of the answer is longer than the others.")
    assert all(len(item) >= MIN_SENTENCE_CHARACTERS for item in sentences)
    assert sentences[0].startswith("It worked.")


def test_an_over_long_sentence_is_wrapped_below_the_limit():
    long_sentence = ", ".join(f"clause number {index}" for index in range(80)) + "."
    pieces = split_sentences(long_sentence)
    assert len(pieces) > 1
    assert all(len(piece) <= MAX_SENTENCE_CHARACTERS + 1 for piece in pieces)
    assert "".join(piece.strip(".").replace(",", "").replace(" ", "") for piece in pieces) == long_sentence.strip(".").replace(",", "").replace(" ", "")


def test_a_long_run_with_no_spaces_still_terminates():
    pieces = split_sentences("x" * 1000)
    assert len(pieces) >= 4 and all(len(piece) <= MAX_SENTENCE_CHARACTERS + 1 for piece in pieces)


def test_to_pcm16_clips_and_scales():
    audio = np.array([0.0, 0.5, 1.0, 2.0, -3.0], dtype=np.float32)
    data = kokoro_engine.to_pcm16(audio)
    decoded = np.frombuffer(data, dtype="<i2")
    assert decoded.tolist() == [0, 16383, 32767, 32767, -32767]


def test_the_engine_rejects_an_unknown_voice_before_touching_the_model():
    engine = kokoro_engine.KokoroEngine()
    with pytest.raises(ValueError):
        engine._voice("../../etc/passwd")


class _FakeEngine:
    def __init__(self, audio):
        self.audio = audio
        self.calls = []
        self.unloaded = 0

    def synthesize(self, text, voice, speed):
        self.calls.append((text, voice, speed))
        return self.audio

    def unload(self):
        self.unloaded += 1


@pytest.mark.asyncio
async def test_text_to_speech_returns_pcm_for_audio_and_empty_bytes_for_silence():
    engine = _FakeEngine(np.array([0.0, 1.0], dtype=np.float32))
    tts = TextToSpeech(engine_factory=lambda: engine)
    try:
        assert await tts.synthesize_pcm16("Hello there.", "af_heart", 1.0) == (np.array([0, 32767], dtype="<i2")).tobytes()
        engine.audio = np.zeros(0, dtype=np.float32)
        assert await tts.synthesize_pcm16("...", "af_heart", 1.0) == b""
        await tts.unload()
        assert engine.unloaded == 1
        assert engine.calls[0] == ("Hello there.", "af_heart", 1.0)
    finally:
        tts.shutdown()


class _FakeG2P:
    def __init__(self, calls):
        self.calls = calls

    def __call__(self, text):
        self.calls.append(text)
        return ("a" * len(text), [])


def _phonemizer_with_fake_g2p():
    calls = []
    instance = phonemizer.KokoroPhonemizer()
    instance._engines[False] = _FakeG2P(calls)
    instance._engines[True] = _FakeG2P(calls)
    return instance, calls


def test_phonemizer_returns_nothing_for_blank_text_and_one_chunk_for_short_text():
    instance, _ = _phonemizer_with_fake_g2p()
    assert instance.phonemize("   ", False) == []
    assert instance.phonemize("Hello world.", False) == ["a" * len("Hello world.")]


def test_phonemizer_splits_over_long_text_into_bounded_chunks_in_order():
    instance, _ = _phonemizer_with_fake_g2p()
    text = " ".join(f"Sentence {index} is here." for index in range(60))
    chunks = instance.phonemize(text, False)
    assert len(chunks) > 1
    assert all(len(chunk) <= phonemizer.MAX_PHONEMES for chunk in chunks)
    assert sum(len(chunk) for chunk in chunks) >= len(text) - len(chunks) * 2


def test_phonemizer_never_recurses_forever_on_unbreakable_text():
    instance, _ = _phonemizer_with_fake_g2p()
    chunks = instance.phonemize("w" * 5000, False)
    assert chunks and all(len(chunk) <= phonemizer.MAX_PHONEMES for chunk in chunks)
