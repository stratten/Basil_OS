import asyncio
import struct

import pytest

from api.services.voice_mode import speech_queue
from api.services.voice_mode.speech_queue import (
    AUDIO_TAG,
    CHUNK_BYTES,
    PRIORITY_PROACTIVE,
    PRIORITY_REPLY,
    SpeechQueue,
)


class Harness:
    def __init__(self, *, pcm_bytes=4800, quiet=10.0, now=0.0):
        self.json_messages = []
        self.byte_messages = []
        self.remembered = []
        self.synthesized = []
        self.pcm_bytes = pcm_bytes
        self.voice = ("af_heart", 1.0)
        self.fail_once = set()
        self.quiet = quiet
        self.now = now
        self.queue = SpeechQueue(
            synthesize=self._synthesize,
            send_json=self._send_json,
            send_bytes=self._send_bytes,
            voice_and_rate=lambda: self.voice,
            remember=self.remembered.append,
            user_quiet_seconds=lambda: self.quiet,
            clock=lambda: self.now,
        )

    async def _synthesize(self, sentence, voice, rate):
        self.synthesized.append((sentence, voice, rate))
        if sentence in self.fail_once:
            self.fail_once.discard(sentence)
            raise RuntimeError("synthesis failed")
        return b"\x01\x00" * (self.pcm_bytes // 2)

    async def _send_json(self, message):
        self.json_messages.append(message)

    async def _send_bytes(self, data):
        self.byte_messages.append(data)

    def types(self):
        return [message["type"] for message in self.json_messages]

    async def wait_for(self, predicate, timeout=3.0):
        deadline = asyncio.get_running_loop().time() + timeout
        while not predicate():
            assert asyncio.get_running_loop().time() < deadline, f"timed out; saw {self.json_messages}"
            await asyncio.sleep(0.01)


@pytest.mark.asyncio
async def test_item_is_spoken_in_order_and_finishes_when_the_client_reports_idle():
    harness = Harness()
    harness.queue.start()
    speech_id = harness.queue.enqueue("Hello there. This is a test.")
    await harness.wait_for(lambda: "speech_end" in harness.types())
    assert harness.types() == ["speech_start", "speech_end"]
    assert harness.json_messages[0]["speech_id"] == speech_id
    assert harness.remembered == ["Hello there. This is a test."]
    assert [item[0] for item in harness.synthesized] == ["Hello there.", "This is a test."]
    assert all(item[1:] == ("af_heart", 1.0) for item in harness.synthesized)
    assert all(data[:1] == AUDIO_TAG and struct.unpack("<I", data[1:5])[0] == speech_id for data in harness.byte_messages)
    assert harness.queue.has_pending is True
    harness.queue.on_playback_idle(speech_id)
    await harness.wait_for(lambda: harness.queue.has_pending is False)
    await harness.queue.close()


@pytest.mark.asyncio
async def test_large_audio_is_cut_into_chunks_no_larger_than_the_limit():
    harness = Harness(pcm_bytes=25000)
    harness.queue.start()
    speech_id = harness.queue.enqueue("One sentence only.")
    await harness.wait_for(lambda: "speech_end" in harness.types())
    payloads = [len(data) - 5 for data in harness.byte_messages]
    assert payloads == [CHUNK_BYTES, CHUNK_BYTES, 25000 - 2 * CHUNK_BYTES]
    harness.queue.on_playback_idle(speech_id)
    await harness.queue.close()


@pytest.mark.asyncio
async def test_missing_idle_report_is_forgiven_after_the_grace_period(monkeypatch):
    monkeypatch.setattr(speech_queue, "PLAYBACK_IDLE_GRACE_SECONDS", 0.05)
    harness = Harness(pcm_bytes=480)
    harness.queue.start()
    harness.queue.enqueue("Short.")
    await harness.wait_for(lambda: harness.queue.has_pending is False)
    await harness.queue.close()


@pytest.mark.asyncio
async def test_text_with_nothing_speakable_produces_no_events():
    harness = Harness()
    harness.queue.start()
    harness.queue.enqueue("")
    await asyncio.sleep(0.1)
    assert harness.json_messages == [] and harness.queue.has_pending is False
    await harness.queue.close()


def test_replies_jump_ahead_of_queued_proactive_items_but_keep_their_own_order():
    harness = Harness()
    proactive = harness.queue.enqueue("Task finished.", priority=PRIORITY_PROACTIVE)
    first_reply = harness.queue.enqueue("Reply one.", priority=PRIORITY_REPLY)
    second_reply = harness.queue.enqueue("Reply two.", priority=PRIORITY_REPLY)
    assert [item.speech_id for item in harness.queue._items] == [first_reply, second_reply, proactive]
    assert harness.queue._items[-1].expires_at == speech_queue.PROACTIVE_EXPIRY_SECONDS
    assert harness.queue._items[0].expires_at is None


@pytest.mark.asyncio
async def test_interrupt_drops_the_queue_cancels_playback_and_tells_the_client():
    harness = Harness()
    harness.queue.start()
    first = harness.queue.enqueue("Playing now.")
    harness.queue.enqueue("Never spoken.")
    await harness.wait_for(lambda: "speech_end" in harness.types())
    await harness.queue.interrupt()
    await harness.wait_for(lambda: harness.queue.has_pending is False)
    assert harness.types()[-1] == "stop_playback"
    assert harness.types().count("speech_start") == 1 and first == harness.json_messages[0]["speech_id"]
    await harness.queue.close()


@pytest.mark.asyncio
async def test_close_never_notifies_the_client():
    harness = Harness()
    harness.queue.start()
    harness.queue.enqueue("Some text.")
    await harness.wait_for(lambda: "speech_end" in harness.types())
    await harness.queue.close()
    assert "stop_playback" not in harness.types()


@pytest.mark.asyncio
async def test_proactive_items_wait_until_the_user_has_been_quiet(monkeypatch):
    harness = Harness(quiet=0.0)
    harness.queue.start()
    harness.queue.enqueue("Your task finished.", priority=PRIORITY_PROACTIVE)
    await asyncio.sleep(0.4)
    assert harness.json_messages == []
    harness.quiet = 5.0
    await harness.wait_for(lambda: "speech_end" in harness.types(), timeout=3.0)
    await harness.queue.close()


@pytest.mark.asyncio
async def test_replies_do_not_wait_for_quiet_and_expired_proactive_items_are_dropped():
    harness = Harness(quiet=0.0, now=0.0)
    harness.queue.start()
    harness.queue.enqueue("Stale news.", priority=PRIORITY_PROACTIVE)
    harness.now = speech_queue.PROACTIVE_EXPIRY_SECONDS + 1
    reply = harness.queue.enqueue("Answer.", priority=PRIORITY_REPLY)
    await harness.wait_for(lambda: "speech_end" in harness.types())
    assert [message["speech_id"] for message in harness.json_messages if message["type"] == "speech_start"] == [reply]
    harness.queue.on_playback_idle(reply)
    await harness.wait_for(lambda: harness.queue.has_pending is False)
    assert harness.queue.has_pending is False
    await harness.queue.close()


@pytest.mark.asyncio
async def test_a_proactive_item_that_expires_while_waiting_is_dropped():
    harness = Harness(quiet=0.0, now=0.0)
    harness.queue.start()
    harness.queue.enqueue("Stale news.", priority=PRIORITY_PROACTIVE)
    await asyncio.sleep(0.1)
    harness.now = speech_queue.PROACTIVE_EXPIRY_SECONDS + 1
    await harness.wait_for(lambda: harness.queue.has_pending is False, timeout=3.0)
    assert harness.json_messages == []
    await harness.queue.close()


async def _speak_first_item_then_queue_second(harness, first="First one.", second="Second one."):
    harness.queue.start()
    first_id = harness.queue.enqueue(first)
    await harness.wait_for(lambda: "speech_end" in harness.types())
    second_id = harness.queue.enqueue(second)
    return first_id, second_id


@pytest.mark.asyncio
async def test_the_next_reply_is_synthesized_while_the_current_one_is_still_playing_and_only_once():
    harness = Harness()
    first_id, second_id = await _speak_first_item_then_queue_second(harness)
    await harness.wait_for(lambda: ("Second one.", "af_heart", 1.0) in harness.synthesized)
    assert harness.types().count("speech_start") == 1
    harness.queue.on_playback_idle(first_id)
    await harness.wait_for(lambda: harness.types().count("speech_end") == 2)
    assert [item[0] for item in harness.synthesized].count("Second one.") == 1
    harness.queue.on_playback_idle(second_id)
    await harness.queue.close()


@pytest.mark.asyncio
async def test_interrupting_discards_the_prefetched_reply_and_it_is_never_spoken():
    harness = Harness()
    first_id, _ = await _speak_first_item_then_queue_second(harness)
    await harness.wait_for(lambda: ("Second one.", "af_heart", 1.0) in harness.synthesized)
    await harness.queue.interrupt()
    await asyncio.sleep(0.1)
    assert harness.types().count("speech_start") == 1 and harness.queue._prefetched == {}
    await harness.queue.close()


@pytest.mark.asyncio
async def test_a_voice_change_after_prefetch_means_the_sentence_is_synthesized_again_in_the_new_voice():
    harness = Harness()
    first_id, second_id = await _speak_first_item_then_queue_second(harness)
    await harness.wait_for(lambda: ("Second one.", "af_heart", 1.0) in harness.synthesized)
    harness.voice = ("bf_emma", 1.2)
    harness.queue.on_playback_idle(first_id)
    await harness.wait_for(lambda: ("Second one.", "bf_emma", 1.2) in harness.synthesized)
    await harness.wait_for(lambda: harness.types().count("speech_end") == 2)
    harness.queue.on_playback_idle(second_id)
    await harness.queue.close()


@pytest.mark.asyncio
async def test_a_failed_prefetch_falls_back_to_normal_synthesis_and_the_reply_is_still_spoken():
    harness = Harness()
    harness.fail_once.add("Second one.")
    first_id, second_id = await _speak_first_item_then_queue_second(harness)
    await harness.wait_for(lambda: ("Second one.", "af_heart", 1.0) in harness.synthesized)
    harness.queue.on_playback_idle(first_id)
    await harness.wait_for(lambda: harness.types().count("speech_end") == 2)
    assert [item[0] for item in harness.synthesized].count("Second one.") == 2
    harness.queue.on_playback_idle(second_id)
    await harness.queue.close()


@pytest.mark.asyncio
async def test_proactive_items_are_never_prefetched():
    harness = Harness()
    harness.queue.start()
    first_id = harness.queue.enqueue("First one.")
    await harness.wait_for(lambda: "speech_end" in harness.types())
    harness.queue.enqueue("Heads up.", priority=PRIORITY_PROACTIVE)
    await asyncio.sleep(0.1)
    assert ("Heads up.", "af_heart", 1.0) not in harness.synthesized
    harness.queue.on_playback_idle(first_id)
    await harness.queue.close()


@pytest.mark.asyncio
async def test_a_reply_that_arrives_during_a_long_item_is_prefetched_once_the_item_has_finished_synthesizing():
    harness = Harness()
    harness.queue.start()
    first_id = harness.queue.enqueue("One. Two. Three.")
    await harness.wait_for(lambda: "speech_end" in harness.types())
    await harness.wait_for(lambda: harness.queue._producing_done)
    harness.queue.enqueue("Late reply.")
    await harness.wait_for(lambda: ("Late reply.", "af_heart", 1.0) in harness.synthesized)
    harness.queue.on_playback_idle(first_id)
    await harness.queue.close()
