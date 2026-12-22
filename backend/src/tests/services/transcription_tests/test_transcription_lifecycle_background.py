"""The transcription lifecycle must never make the user wait for the database.

A saturated SQLite write lock once held the paste of a 1.5 second transcription for a full minute, because the pending-row insert and the status update each waited 30 seconds for the lock and then failed. These tests pin the replacement behavior: begin, complete and fail return at once, writes run in order in the background, retry after a failure, and fall back to writing the whole row when the pending insert never landed.
"""

import asyncio

import pytest

from api.core.knowledge.sqlite.transcription_repository import TranscriptionRepository
from api.services.transcription.processing import transcription_lifecycle as lifecycle


@pytest.fixture
def repo(tmp_path, monkeypatch):
    repository = TranscriptionRepository(tmp_path / "transcriptions.db")

    async def _repository():
        return repository

    monkeypatch.setattr(lifecycle, "_repository", _repository)
    monkeypatch.setattr(
        lifecycle,
        "save_audio_to_wav",
        lambda **_kwargs: tmp_path / "recording.wav",
    )
    monkeypatch.setattr(lifecycle, "PERSIST_RETRY_DELAYS_SECONDS", (0.0, 0.0, 0.0))
    return repository


async def _begin(context_info=None):
    return await lifecycle.begin(
        b"\x00" * 64000,
        context_info,
        model_name="openai/whisper-1",
        language="en",
    )


@pytest.mark.asyncio
async def test_begin_and_complete_return_while_the_database_is_blocked(repo, monkeypatch):
    release = asyncio.Event()
    original_save = repo.save_transcription

    async def blocked_save(transcription, **kwargs):
        await release.wait()
        return await original_save(transcription, **kwargs)

    monkeypatch.setattr(repo, "save_transcription", blocked_save)

    stub = await asyncio.wait_for(_begin(), timeout=1.0)
    assert stub.id is not None
    await asyncio.wait_for(lifecycle.complete(stub, "hello there ", processing_time_ms=1500), timeout=1.0)
    assert await original_save_get(repo, stub.id) is None

    release.set()
    assert await lifecycle.wait_for_pending_writes(timeout=5.0)

    row = await repo.get_transcription(stub.id)
    assert row is not None
    assert row.status == lifecycle.STATUS_COMPLETED
    assert row.transcription_text == "hello there "
    assert row.processing_time_ms == 1500


async def original_save_get(repository, transcription_id):
    return await repository.get_transcription(transcription_id)


@pytest.mark.asyncio
async def test_pending_insert_is_retried_and_the_completed_update_follows_it(repo, monkeypatch):
    original_save = repo.save_transcription
    attempts = {"count": 0}

    async def flaky_save(transcription, **kwargs):
        attempts["count"] += 1
        if attempts["count"] < 3:
            raise RuntimeError("Timed out after 30.0s waiting for the SQLite write coordinator")
        return await original_save(transcription, **kwargs)

    monkeypatch.setattr(repo, "save_transcription", flaky_save)

    stub = await _begin()
    await lifecycle.complete(stub, "retried text ", processing_time_ms=900)
    assert await lifecycle.wait_for_pending_writes(timeout=5.0)

    row = await repo.get_transcription(stub.id)
    assert attempts["count"] == 3
    assert row is not None
    assert row.status == lifecycle.STATUS_COMPLETED
    assert row.transcription_text == "retried text "


@pytest.mark.asyncio
async def test_complete_writes_the_whole_row_when_the_pending_insert_never_landed(repo, monkeypatch):
    original_save = repo.save_transcription
    state = {"fail_inserts": True}

    async def save(transcription, **kwargs):
        if state["fail_inserts"] and transcription.status == lifecycle.STATUS_PENDING:
            raise RuntimeError("write coordinator timeout")
        return await original_save(transcription, **kwargs)

    monkeypatch.setattr(repo, "save_transcription", save)

    stub = await _begin()
    await lifecycle.complete(stub, "recovered text ", processing_time_ms=1200)
    assert await lifecycle.wait_for_pending_writes(timeout=5.0)

    row = await repo.get_transcription(stub.id)
    assert row is not None
    assert row.status == lifecycle.STATUS_COMPLETED
    assert row.transcription_text == "recovered text "
    assert row.audio_file_path.endswith("recording.wav")


@pytest.mark.asyncio
async def test_fail_writes_the_whole_row_so_the_audio_stays_retryable(repo, monkeypatch):
    original_save = repo.save_transcription

    async def save(transcription, **kwargs):
        if transcription.status == lifecycle.STATUS_PENDING:
            raise RuntimeError("write coordinator timeout")
        return await original_save(transcription, **kwargs)

    monkeypatch.setattr(repo, "save_transcription", save)

    stub = await _begin()
    await lifecycle.fail(stub, "model exploded")
    assert await lifecycle.wait_for_pending_writes(timeout=5.0)

    row = await repo.get_transcription(stub.id)
    assert row is not None
    assert row.status == lifecycle.STATUS_FAILED
    assert row.error_message == "model exploded"


@pytest.mark.asyncio
async def test_retranscription_marks_the_existing_row_pending_then_completed(repo, tmp_path):
    first = await _begin()
    await lifecycle.complete(first, "first pass ", processing_time_ms=500)
    assert await lifecycle.wait_for_pending_writes(timeout=5.0)

    retranscription = await lifecycle.begin(
        b"",
        {
            "source": "retranscription",
            "existing_audio_path": str(tmp_path / "recording.wav"),
            "transcription_id": first.id,
        },
        model_name="openai/whisper-1",
    )
    assert retranscription.is_retranscription
    assert retranscription.id == first.id
    await lifecycle.complete(retranscription, "second pass ", processing_time_ms=700)
    assert await lifecycle.wait_for_pending_writes(timeout=5.0)

    row = await repo.get_transcription(first.id)
    assert row is not None
    assert row.status == lifecycle.STATUS_COMPLETED
    assert row.transcription_text == "second pass "


@pytest.mark.asyncio
async def test_contexts_excluded_from_history_schedule_no_writes(repo):
    stub = await _begin({"assistant_session": True})
    assert stub.id is None
    assert stub.persist_tail is None
    await lifecycle.complete(stub, "ignored ")
    assert await lifecycle.wait_for_pending_writes(timeout=1.0)


@pytest.mark.asyncio
async def test_giving_up_after_every_retry_does_not_raise_into_the_caller(repo, monkeypatch):
    async def always_fail(transcription, **kwargs):
        raise RuntimeError("write coordinator timeout")

    monkeypatch.setattr(repo, "save_transcription", always_fail)

    stub = await _begin()
    await lifecycle.complete(stub, "lost text ", processing_time_ms=100)
    assert await lifecycle.wait_for_pending_writes(timeout=5.0)
    assert await repo.get_transcription(stub.id) is None
